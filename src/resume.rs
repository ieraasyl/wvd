use crate::{
    db::Progress,
    library::{Library, Media},
};
use anyhow::{Context, Result, bail};
use nucleo_matcher::{
    Matcher,
    pattern::{AtomKind, CaseMatching, Normalization, Pattern},
};
use std::{cmp::Ordering, collections::HashMap, path::PathBuf};

/// What `wvd resume` plays: the first Continue watching item, or with a query, the item for the
/// name that matches it best.
///
/// Names are the titles and season groups the browser shows, so `Show Season 2` asks for that
/// season. An exact name wins outright. Otherwise every word must match in order, taken
/// literally rather than as a search operator, and the best-scoring names compete.
pub fn pick<'a>(
    library: &'a Library,
    history: &HashMap<PathBuf, Progress>,
    query: Option<&str>,
) -> Result<&'a Media> {
    let candidates = candidates(library, history);
    let Some(query) = query.map(str::trim).filter(|query| !query.is_empty()) else {
        return candidates
            .into_iter()
            .next()
            .context("Nothing to resume in this library. Open `wvd` to choose a video");
    };
    let mut names: Vec<&str> = library
        .groups
        .keys()
        .map(String::as_str)
        .chain(library.items().map(|item| item.title.as_str()))
        .collect();
    names.sort_unstable();
    names.dedup();
    let lowercase = query.to_lowercase();
    let mut best: Vec<&str> = names
        .iter()
        .copied()
        .filter(|name| name.to_lowercase() == lowercase)
        .collect();
    if best.is_empty() {
        let pattern = Pattern::new(
            query,
            CaseMatching::Ignore,
            Normalization::Smart,
            AtomKind::Fuzzy,
        );
        let matches = pattern.match_list(names, &mut Matcher::default());
        let Some(&(_, top)) = matches.first() else {
            bail!("No title in your library matches \"{query}\"");
        };
        // Names that match equally well are all fair answers, so one with something to resume
        // wins. A title ties with its season groups, so a plain title is never held to a season.
        best = matches
            .iter()
            .take_while(|(_, score)| *score == top)
            .map(|(name, _)| *name)
            .collect();
    }
    candidates
        .into_iter()
        .find(|item| {
            best.iter()
                .any(|&name| name == item.title || name == item.group())
        })
        .with_context(|| {
            format!(
                "Nothing to resume in {}. Open `wvd` to choose a video",
                best[0]
            )
        })
}

pub fn candidates<'a>(
    library: &'a Library,
    history: &HashMap<PathBuf, Progress>,
) -> Vec<&'a Media> {
    let mut series: HashMap<&str, Vec<&Media>> = HashMap::new();
    let mut candidates = Vec::new();
    for item in library.items() {
        if item.regular_episode().is_some() {
            series.entry(&item.title).or_default().push(item);
        } else if let Some(progress) = history.get(&item.path)
            && !progress.watched
            && progress.position > 0.0
        {
            candidates.push((true, progress.updated, item));
        }
    }

    for episodes in series.into_values() {
        let most_recent = |watched| {
            episodes
                .iter()
                .copied()
                .filter_map(|item| {
                    let progress = history.get(&item.path)?;
                    (progress.watched == watched && (watched || progress.position > 0.0))
                        .then_some((item, progress.updated))
                })
                .max_by(|(a, a_updated), (b, b_updated)| {
                    a_updated.cmp(b_updated).then_with(|| episode_order(a, b))
                })
        };
        if let Some((item, updated)) = most_recent(false) {
            candidates.push((true, updated, item));
        } else if let Some((item, updated)) = most_recent(true)
            && let Some(next) = next_after(episodes.into_iter(), item, history)
        {
            candidates.push((false, updated, next));
        }
    }

    candidates.sort_unstable_by(|(a_partial, a_updated, a), (b_partial, b_updated, b)| {
        b_partial
            .cmp(a_partial)
            .then_with(|| b_updated.cmp(a_updated))
            .then_with(|| a.path.cmp(&b.path))
    });
    candidates.into_iter().map(|(_, _, item)| item).collect()
}

pub fn next_episode<'a>(
    library: &'a Library,
    current: &Media,
    history: &HashMap<PathBuf, Progress>,
) -> Option<&'a Media> {
    let series = library.items().filter(|item| item.title == current.title);
    next_after(series, current, history)
}

fn next_after<'a>(
    series: impl Iterator<Item = &'a Media>,
    current: &Media,
    history: &HashMap<PathBuf, Progress>,
) -> Option<&'a Media> {
    let current_episode = current.regular_episode()?;
    series
        .filter(|item| {
            item.regular_episode().is_some_and(|episode| {
                if item.season == current.season {
                    episode > current_episode
                } else {
                    matches!((item.season, current.season), (Some(a), Some(b)) if a > b)
                }
            }) && !history
                .get(&item.path)
                .is_some_and(|progress| progress.watched)
        })
        .min_by(|a, b| episode_order(a, b))
}

fn episode_order(a: &Media, b: &Media) -> Ordering {
    a.season
        .cmp(&b.season)
        .then_with(|| {
            a.episode
                .unwrap_or_default()
                .total_cmp(&b.episode.unwrap_or_default())
        })
        .then_with(|| a.path.cmp(&b.path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resumes_one_regular_episode_per_series_and_skips_finished_movies() {
        let [
            first,
            second,
            third,
            next_season,
            later_season,
            extra,
            other,
            other_next,
            movie,
        ] = [
            "Show.S01E01.mkv",
            "Show.S01E02.mkv",
            "Show.S01E03.mkv",
            "Show.S02E01.mkv",
            "Show.S10E01.mkv",
            "Show.S01E03.5.mkv",
            "Other - 01.mkv",
            "Other - 02.mkv",
            "Movie.mkv",
        ]
        .map(|name| crate::library::parse(PathBuf::from(name), None));
        let mut library = Library::default();
        for media in [
            &first,
            &second,
            &third,
            &next_season,
            &later_season,
            &extra,
            &other,
            &other_next,
            &movie,
        ] {
            library
                .groups
                .entry(media.group())
                .or_default()
                .push(media.clone());
        }
        let mut history: HashMap<_, _> = [
            (&first, false, 1),
            (&second, false, 2),
            (&third, true, 5),
            (&other, true, 4),
            (&movie, true, 6),
        ]
        .into_iter()
        .map(|(media, watched, updated)| {
            (
                media.path.clone(),
                Progress {
                    watched,
                    updated,
                    position: 60.0,
                    ..Progress::default()
                },
            )
        })
        .collect();
        let continuing_paths = |history: &HashMap<PathBuf, Progress>| {
            candidates(&library, history)
                .into_iter()
                .map(|item| item.path.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            continuing_paths(&history),
            [second.path.clone(), other_next.path.clone()]
        );

        for episode in [&first, &second] {
            history.get_mut(&episode.path).unwrap().watched = true;
        }
        assert_eq!(
            continuing_paths(&history),
            [next_season.path.clone(), other_next.path]
        );
        assert_eq!(
            next_episode(&library, &third, &history).unwrap().path,
            next_season.path
        );
        assert!(next_episode(&library, &extra, &history).is_none());
        assert!(next_episode(&library, &later_season, &history).is_none());
    }

    #[test]
    fn resumes_the_title_that_best_matches_a_query() {
        let [ao_first, ao_second, kuroko_first, kuroko_second, movie] = [
            "Ao no Hako - 01.mkv",
            "Ao no Hako - 02.mkv",
            "Kuroko no Basket - 01.mkv",
            "Kuroko no Basket - 02.mkv",
            "Movie.mkv",
        ]
        .map(|name| crate::library::parse(PathBuf::from(name), None));
        let mut library = Library::default();
        for media in [&ao_first, &ao_second, &kuroko_first, &kuroko_second, &movie] {
            library
                .groups
                .entry(media.group())
                .or_default()
                .push(media.clone());
        }
        let history: HashMap<_, _> = [(&ao_first, true, 1), (&kuroko_first, false, 2)]
            .into_iter()
            .map(|(media, watched, updated)| {
                let progress = Progress {
                    watched,
                    updated,
                    position: 60.0,
                    ..Progress::default()
                };
                (media.path.clone(), progress)
            })
            .collect();
        let picked = |query| pick(&library, &history, query).map(|item| item.path.clone());
        assert_eq!(picked(None).unwrap(), kuroko_first.path);
        assert_eq!(picked(Some("  ")).unwrap(), kuroko_first.path);
        assert_eq!(picked(Some("ao")).unwrap(), ao_second.path);
        assert_eq!(picked(Some("KUROKO")).unwrap(), kuroko_first.path);
        let error = |query| {
            pick(&library, &history, Some(query))
                .unwrap_err()
                .to_string()
        };
        assert_eq!(
            error("movie"),
            "Nothing to resume in Movie. Open `wvd` to choose a video"
        );
        assert_eq!(error("zzz"), "No title in your library matches \"zzz\"");
        assert!(pick(&Library::default(), &history, None).is_err());
    }

    #[test]
    fn prefers_exact_and_literal_names_and_honors_seasons() {
        let items = [
            "Blue Planet.mkv",
            "Planet Blue.mkv",
            "Joker.mkv",
            "Joker$.mkv",
            "The.Show.S01E01.mkv",
            "The.Show.S02E01.mkv",
            "The.Show.S02E02.mkv",
        ]
        .map(|name| crate::library::parse(PathBuf::from(name), None));
        let [blue, planet, joker, dollar, first, second, _] = &items;
        let mut library = Library::default();
        for media in &items {
            library
                .groups
                .entry(media.group())
                .or_default()
                .push(media.clone());
        }
        // Every movie is partly watched, the most recent last, so ties go to the later one.
        let history: HashMap<_, _> = [
            (blue, false, 1),
            (planet, false, 2),
            (joker, false, 3),
            (dollar, false, 4),
            (first, true, 5),
            (second, false, 6),
        ]
        .into_iter()
        .map(|(media, watched, updated)| {
            let progress = Progress {
                watched,
                updated,
                position: 60.0,
                ..Progress::default()
            };
            (media.path.clone(), progress)
        })
        .collect();
        let picked = |query| pick(&library, &history, Some(query)).map(|item| item.path.clone());
        assert_eq!(picked("blue planet").unwrap(), blue.path);
        assert_eq!(picked("Planet Blue").unwrap(), planet.path);
        assert_eq!(picked("joker").unwrap(), joker.path);
        assert_eq!(picked("Joker$").unwrap(), dollar.path);
        assert_eq!(picked("jok$").unwrap(), dollar.path);
        assert!(picked("!").is_err());
        // A plain title resumes wherever the series is, and a season name only that season.
        assert_eq!(picked("show").unwrap(), second.path);
        assert_eq!(picked("The Show Season 2").unwrap(), second.path);
        assert_eq!(
            pick(&library, &history, Some("the show season 1"))
                .unwrap_err()
                .to_string(),
            "Nothing to resume in The Show · Season 1. Open `wvd` to choose a video"
        );
    }
}

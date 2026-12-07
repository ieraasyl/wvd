# Contributing

Thanks for helping with wvd.

## Report a problem

[Open an issue](https://github.com/ieraasyl/wvd/issues/new/choose) and pick a
form. If wvd shows a video under the wrong title, season, or episode, use **A
file is misread** and paste the exact file paths. Names are all wvd has to go
on, so they matter more than anything else.

## Change the code

Small fixes are welcome as pull requests. For a new feature, open an issue
first so we can agree on the behavior before you spend time on it.

The [Development](README.md#development) section of the README covers running
wvd from source. Before you open a pull request, run the checks:

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

Use a [Conventional Commits](https://www.conventionalcommits.org/) title for the
pull request, such as `fix(library): read episode numbers after a dash`, since
it becomes the commit message when it's merged.

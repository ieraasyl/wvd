/* Copy buttons. Inlined into the page's <script type="module"> by the inline-csp plugin and
   hashed into the CSP. Without JavaScript the buttons stay hidden, and one click on a command
   selects all of it. Writes only text and attributes, so Trusted Types block nothing. */
const timers = new WeakMap();
let last = "";

function report(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(timers.get(button));
  /* Clicking again while the message shows keeps it up: nothing restarts or moves. */
  button.removeAttribute(ok ? "data-failed" : "data-copied");
  button.setAttribute(ok ? "data-copied" : "data-failed", "");
  let message = ok ? "Copied!" : "Copy failed";
  /* VoiceOver skips a message equal to the previous one, so every other one ends in a
     zero-width space, which changes nothing on screen */
  if (message === last) message += "\u200b";
  last = message;
  tip.textContent = message;
  timers.set(
    button,
    setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      /* clear the message once it has faded out */
      timers.set(
        button,
        setTimeout(() => (tip.textContent = ""), 250),
      );
    }, 2000),
  );
}

async function copy(button, target) {
  const text = target.innerText.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    report(button, true);
  } catch {
    report(button, false);
  }
}

if ("CommandEvent" in window) {
  /* command events don't bubble, so listen in the capture phase */
  document.addEventListener(
    "command",
    (event) => {
      if (event.command === "--copy") copy(event.source, event.target);
    },
    true,
  );
} else {
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const button = event.target.closest('button[command="--copy"]');
    const target = button && document.getElementById(button.getAttribute("commandfor"));
    if (target) copy(button, target);
  });
}

for (const button of document.querySelectorAll('button[command="--copy"]')) button.hidden = false;

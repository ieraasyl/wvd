/* Copy buttons. Inlined into the page's <script type="module"> by the inline-csp plugin and
   hashed into the CSP. Without JavaScript the buttons stay hidden, and one click on a command
   selects all of it. Writes only text and attributes, so Trusted Types block nothing. */
const timers = new WeakMap();
let last = "";

function report(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(timers.get(button));
  button.removeAttribute("data-copied");
  button.removeAttribute("data-failed");
  let message = ok ? "Copied" : "Copy failed";
  /* VoiceOver skips a message equal to the previous one */
  if (message === last) message += " ";
  last = message;
  tip.textContent = "";
  button.setAttribute(ok ? "data-copied" : "data-failed", "");
  requestAnimationFrame(() => (tip.textContent = message));
  timers.set(
    button,
    setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      tip.textContent = "";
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

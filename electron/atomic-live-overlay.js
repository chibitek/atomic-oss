// Atomic Live pointing overlay script (atomic-live-overlay.html): shows where an
// instant command acts. Sandboxed, click-through, nothing logged.
"use strict";

const pointer = document.getElementById("pointer");
const tag = document.getElementById("tag");
let hideTimer = 0;
window.atomicLive.onPoint(({ x, y, label }) => {
  pointer.style.left = x + "px";
  pointer.style.top = y + "px";
  pointer.style.display = "block";
  tag.textContent = label || "";
  tag.style.left = x + 22 + "px";
  tag.style.top = y + 10 + "px";
  tag.style.display = label ? "block" : "none";
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { pointer.style.display = "none"; tag.style.display = "none"; }, 2500);
});

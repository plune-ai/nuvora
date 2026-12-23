// The theme follows the system until a person chooses one.
const root = document.documentElement;
const chosen = localStorage.getItem("theme");
if (chosen === "light" || chosen === "dark") root.dataset.theme = chosen;
addEventListener("DOMContentLoaded", () => {
  const buttons = document.querySelector(".th");
  buttons.hidden = false;
  buttons.addEventListener("click", (event) => {
    const theme = event.target.closest("button")?.dataset.set;
    if (theme) localStorage.setItem("theme", (root.dataset.theme = theme));
  });
});

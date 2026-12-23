# getnuvora.app

Four pages of plain HTML and CSS, with no build step and no packages. `theme.js` remembers the
chosen theme and does nothing else. Nothing is loaded from another address.

Look at it: `python -m http.server -d site`, then open <http://localhost:8000>.

The header and the footer are repeated in every page. Change all four together.

The site describes version 0.1.0. Before it goes online:

- 0.1.0 is on the releases page, or the download buttons lead nowhere.

A change of this folder on `main` puts the site online (`.github/workflows/site.yml`).

The button "Open a test run" leads to a public report of Plune. Such a link lasts 30 days at most.
This one ends on 22 January 2027 and needs a new one before that.

Fonts: [Inter](https://rsms.me/inter/), SIL Open Font License 1.1. Icons:
[Lucide](https://lucide.dev), ISC License.

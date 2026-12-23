# getnuvora.app

Three pages of plain HTML and CSS, with no build step and no packages. `theme.js` remembers the
chosen theme and does nothing else. Nothing is loaded from another address.

Look at it: `python -m http.server -d site`, then open <http://localhost:8000>.

The header and the footer are repeated in every page. Change all three together.

The site describes version 0.1.0. Before it goes online:

- 0.1.0 is on the releases page, or the download buttons lead nowhere.
- `docs/user-guide.md` is on `main`; the cards of the first page link to it.
- The public report of the tests exists. Its button goes into the block "Tested in Plune", where a
  comment marks the place.

Fonts: [Inter](https://rsms.me/inter/), SIL Open Font License 1.1. Icons:
[Lucide](https://lucide.dev), ISC License.

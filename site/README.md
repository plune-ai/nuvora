# getnuvora.app

Four pages of plain HTML and CSS, with no build step and no packages. `theme.js` remembers the
chosen theme and does nothing else. Nothing is loaded from another address.

Look at it: `python -m http.server -d site`, then open <http://localhost:8000>.

The header and the footer are repeated in every page. Change all four together.

The site describes version 0.1.0. Before it goes online:

- 0.1.0 is on the releases page, or the download buttons lead nowhere.
- The public report of the tests exists. Its button goes into the block "Tested in Plune", where a
  comment marks the place. A public link of Plune lasts 30 days at most, so it needs a new one
  now and then.

Fonts: [Inter](https://rsms.me/inter/), SIL Open Font License 1.1. Icons:
[Lucide](https://lucide.dev), ISC License.

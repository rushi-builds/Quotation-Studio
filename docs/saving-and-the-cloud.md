# Where a quotation is saved

One rule: **a change the Studio has saved is in the cloud workspace, stays there, and is
what the customer's link shows.** The label at the top of the Studio says where the
quotation is saved at this moment.

## The label

| Label | Meaning |
| --- | --- |
| `Saved in cloud · 14:32` | The cloud workspace has every change. It opens the same from the Dashboard and on any other device. |
| `Saving to cloud…` | The change is saved in this browser and is on its way. |
| `Not in cloud yet · retrying` | The cloud did not answer (connection). It is sent again by itself; nothing to do. |
| `Not in cloud · sign in` | Signed out. Changes stay in this browser until you sign in on the Dashboard, then they are sent by themselves. |
| `Not in cloud · changed elsewhere` | The quotation was changed on another device or by someone else. A box offers **Save my version to cloud** or **Open the cloud version**. Nothing is overwritten until you choose. |
| `This browser only · 14:32` | A new quotation that was never saved to the cloud. Press **Save Quotation** (or Ctrl+S) once; after that every change follows by itself. |
| `Saved in this browser · 14:32` | Not signed in, or the Studio is used without the cloud. |
| `Not saved` | The browser's own storage is full. Export a backup. |

## What follows a saved change

- **Every change** is followed by a cloud save until the two copies are the same - also a
  change typed while an earlier save was still travelling.
- **Closing the tab or opening the Dashboard** sends the last change in a request the
  browser completes after the page is gone (only what changed, up to about 60 KB; a
  changed photograph is larger and is sent on the next visit instead).
- **The next visit** - from the Dashboard link or by opening the Studio - first sends
  whatever this browser still owes, but only while the cloud still holds a state this
  browser itself sent or received. If anyone else changed the quotation meanwhile,
  nothing is sent and the Studio says that an unsaved copy is kept in this browser.
- **A customer opening the link** changes the quotation's status in the cloud ("viewed").
  That used to make every later save fail as a conflict. Now the save is repeated on top
  of it and the status is kept.
- **Opening or reading** a quotation saves nothing.

## The customer's link

`portal.html` loads the same document layer as the Studio (`assets/js/document-studio.js`),
so the link shows what was saved in **Pages, sections & text**: reworded lines, removed
pages and sections, added sections, and the cover's system type and "Prepared by".
The Short Proposal link shows edits made to the Short pages.

A link shows the version that was **published**. After changing a quotation the Studio
offers **Publish latest**; the link the customer already has keeps the earlier version
until then (this is deliberate: what a customer was sent does not change under them).

## Still per quotation

A wording change belongs to the quotation it was made in. A new quotation starts from the
standard wording. Company details can be kept as defaults for new quotations, in this
browser only.

## Switching it off

For one browser: `localStorage.setItem('qstudio.cloudKeeper', 'off')` in the console, then
reload. The Studio then saves as it did before 2026-12-11 (one attempt after each change,
label "Saved in this browser"). Remove the key to switch it back on.

## Files

- `assets/js/cloud-keeper.js` - follows the saves `cloud-bridge.js` makes; does not replace them.
- `assets/js/app.js` - calls it after each local save, when a quotation is loaded and when the tab is left; the label.
- `portal.html`, `assets/js/portal.js` - the customer's link loads the document layer.
- `assets/js/document-studio.js`, `assets/js/proposal-v2.js` - a reworded line is marked and equipment-dependent wording leaves it alone.
- Tests: `qa/cloud-keeper.test.cjs`, `qa/customer-link-edits.test.cjs`.

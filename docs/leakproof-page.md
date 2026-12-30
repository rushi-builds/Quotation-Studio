# Leak-Proof Solar Roof page

The page `#pageSystemLeakproof` appears when the additional system is the leak-proof solar roof (`systemEnabled` with `systemTemplate: 'weatherproof'`). It is built by `renderLeakproofShowcase` in `assets/js/document-studio.js`; its rules are the `lp-*` block in `assets/css/bess.css`. The upper half (title, rain picture, three detail photographs) is as before. This note is about the lower half, rebuilt on 2026-12-13.

## Why it changed

The owner found the lower half repeating the proposal. It held two specification boxes: module and inverter (already on the Solution and Technical pages), "Price to be confirmed" (already on the Investment page, and wrong for a roof that is inside the quoted price), "Survey-confirmed area & clear height" (a placeholder, not a fact), and a note that repeated the line under the title.

Each block now has one job, and nothing from the solar specification is repeated.

| Block | Job | Element |
|---|---|---|
| Facts | Three figures that make the case | `aside.lp-facts` |
| Comparison | An ordinary elevated structure against this roof, in four rows | `section.lp-compare-band` |
| Scope | What the roof includes, what it does not, what is known about the site | `section.lp-scope` |
| Marks | Four marks above the footer, as on the other pages | `aside.proposal-value-footer` |

Considered and left out: a pie chart (the page has no whole divided into parts) and a water-path diagram (the three photographs above already show the path).

## Facts and where each figure comes from

1. **Rain on the roof.** Area × 100 mm, in litres; 1 mm of rain on 1 m² is 1 litre. The area is the covered area if the preparer typed one (`systemAreaM2`), otherwise the modules' own area laid at the proposal's tilt (`arrayArea × cos(tiltDeg)`), which is the area the rain sees. The small line prints the area and the depth, and the litres are worked from the area as printed, so the line multiplies out exactly. From one lakh litres the figure reads "1.24 lakh litres". 100 mm is a heavy-rain day: the India Meteorological Department calls 64.5 to 115.5 mm in 24 hours "heavy rain". With no area at all the fact falls back to "1,000 litres … on every 10 m² of roof".
2. **Up to 2.5 °C cooler daytime ceiling.** Dominguez, Kleissl and Luvall, "Effects of solar photovoltaic panels on roof heat transfer", *Solar Energy* 85 (2011) 2244–2255, doi:10.1016/j.solener.2011.06.010; announced by the UC San Diego Jacobs School of Engineering on 18 July 2011. Thermal imaging of one university building on a clear April day showed daytime ceiling temperatures under the panels up to 2.5 K lower than under the exposed roof. Two things from the paper shape the wording:
   - "Daytime" is part of the line because at night the study found the reverse (the ceiling under the panels was warmer).
   - The paper's 38 % is not printed. It is a simulated fall in that roof's yearly cooling load, not a measurement, and on a proposal it is easily read as a promise about the customer's building.

   It is a cited study of one building, not a promise for this site.
3. **2-in-1.** One structure, two jobs; the small line is the proposal's own capacity.

The fact lines are kept short on purpose. Each must stay within two lines (and its basis within one) in any browser: a third line makes the band taller and costs the usual page its open layout. Texts were chosen to fill at most about 85 % of their two lines with and without font hinting; `qa/leakproof-page.test.cjs` holds the line counts.

## Comparison

Four rows: In monsoon rain, Space below, Underside, Rainwater. The claims are the ones the page already made (panel gaps of 15–20 mm, visible clamps and loose conduits, splash over the parapet); only the words are shorter. The 15–20 mm gap is inherited from the previous page and is a typical mid-clamp gap; it was not re-measured for this change.

The rain row reads "Dry floor below the roof". The owner approved that line (14 December 2026): the page needs lines that sell, and none may be untrue. It says what the roof is built to do, as the title ("Engineered to keep every drop outside.") and the hero ("Dry living space below.") already do. For one day (PR #181) the row read "Sealed joints lead the rain into the gutters"; that was put back. The approved template text in `additional-systems.js` still says the design intent is rain protection, "not a blanket leak-free guarantee", and excludes lifetime leak-free performance and invented warranty periods. So the page states no warranty period, no guarantee, no "100 %" and no test standard, and the scope block says the water-test criteria are confirmed in writing after the site survey. A warranty appears only when the preparer types one.

## Scope block

- **Price tag, once, only when there is something to say.** Included in the solar rate: no tag (the green "Included in the quoted price" badge was removed on owner request). Separate with a price: "Quoted separately ₹… incl. tax". Separate with no price: no tag. This page never prints "to be confirmed"; the Investment page states the price basis.
- **Included / Not included.** Fixed lines taken from the template's own equipment and exclusion lists, shortened. They are not fed from the builder's Equipment and Exclusions boxes: those boxes hold long multi-line text that does not fit, and the full text is printed elsewhere.
- **Your site.** Covered area, clear height, drainage and warranty are printed only when the preparer typed them (drainage also when the rainwater page supplies a route). Area and height are known after the site survey, so before it the strip is simply absent.
- **Project note.** `systemAdditions`, inside the block.
- **Basis line.** "Final sizes, drainage route, water-test criteria and warranty terms are confirmed in writing after the site survey."

## Price basis for a newly chosen roof

The owner quotes this roof inside the solar price. `additional-systems.js` is a frozen file and resets "System pricing basis" to "Separately quoted upgrade" whenever a template is chosen, so the default is set where the choice is made: the change handler of the package picker in `assets/js/control-panel.js`.

- Choosing the leak-proof roof in the picker sets "Already included in solar rate / BOM", unless a separate price is already typed.
- The preparer's checklist ("Before sharing") then asks to confirm that the roof is in the entered base rate, with the tick box "I have included this scope in the base rate / BOM", in place of "Upgrade price pending — quote required". Nothing is ticked automatically. The checklist is a reminder; it does not block sharing or download, before or after this change.
- Left as they are: a roof that was already the chosen system, a typed separate price, a pick out of "Saved package + battery", saved proposals, and every other system (carport, pergola and the rest stay "separate").
- "Included, not yet confirmed" is the untouched state of this roof. The picker puts the basis back before the template changes, so switching to another system does not ask "Change system template?" when nothing was typed.

## Terms page

`render.js` (frozen) prints "additional system scope, price and payment terms require separate agreement" under the Terms title for any additional system. For an included leak-proof roof that contradicts the Investment page, so `syncLeakproofTerms` rewrites the line after each render:

- Roof only: "Solar EPC terms • Leak Proof Solar Roof is part of the quoted price; its final scope is confirmed in writing after the site survey."
- With a battery, or rainwater harvesting priced apart, that part keeps its "require separate agreement".
- Any other case keeps the original line.

## Fitting the sheet

The marks need 66 px above the footer: a 42 px row and the 24 px of air that `proposal-values.js` asks for. `fitLeakproofPage` tries, in this order, and takes the first that fits:

1. open layout with room for the marks;
2. one step tighter (`lp-fit-1`) with room for the marks;
3. open layout without the marks;
4. `lp-fit-1` without the marks;
5. `lp-fit-1 lp-fit-2` without the marks.

The photographs are not squeezed to the last step for the sake of four marks. When the room cannot be made, `proposal-values.js` leaves the row out by its own rule.

The open layout keeps about 15 px to spare on the usual proposal, so one more line of text in another browser does not change the layout.

The steps are the page's own classes, not `sp-density-1/2`. The PDF export clones every page, strips `sp-density-*` from each supplement page and refits it by a rule that knows nothing about the marks (`SupplementDesign.fit`); with the shared classes a copy came out looser than the page on screen, with its last line under the marks. The export does not touch `lp-fit-*`.

Every copy made for a PDF is fitted again by the same rule, so the Detailed PDF, the Power Proposal and the one-page roof report show what the screen shows:

| Copy | Made by | Fitted in |
|---|---|---|
| Detailed PDF, proposal without Document Studio edits | `export.js` (frozen) | a wrapper around `SupplementDesign.fit`, installed by `document-studio.js` |
| Detailed PDF with edits, and the roof report | `exportDocument` in `document-studio.js` | `exportDocument` |
| Power Proposal | `Experience.buildPowerPages` | the wrapper around it in `document-studio.js` |

A copy decides on the marks by the row it was cloned with, and hides that row if the fit ended without room for it.

Measured at 794 × 1123 px (footer at 1085, marks at 1043–1085), the same with and without font hinting:

| Proposal | Layout | Content ends | Marks |
|---|---|---|---|
| Roof included, nothing else typed | open | 998 | shown |
| Price, area, height, warranty and a short note typed | `lp-fit-1` | 998 | shown |
| Rainwater page on | `lp-fit-1` | 971 | shown |
| Longest input the fields accept (300-character drainage, 120-character warranty, 450-character note) | `lp-fit-1` | 1060 | left out |

## Document Studio

Saved proposals remember an edited text or a hidden block by its path: tag and position under `#systemLeakproofBody`.

- The comparison is still the first `<section>`, so a proposal that had hidden it keeps it hidden.
- The facts are an `<aside>` and the scope is the second `<section>`; the old page had neither path. Paths of the removed boxes (`div:nth-of-type(6)`, `div:nth-of-type(7)`, `p:nth-of-type(2)`) now point at nothing and hide nothing.
- Values that come from the proposal are locked: litres, tonnes, the area line, capacity, price, site values and the project note. The wording around them can be edited.
- Ticks and marks sit inside flex boxes, not grids, so they are not offered as removable "chart" blocks.
- The four mark labels follow `CONTENT.pageSystemLeakproof.footerValues` when set. There is no field for them in the editor panel yet: `assets/js/editor.js` lists its pages by name and is outside the files this change may touch.

## Seen while testing, not part of this change

In the Power Proposal, the page "Scope, warranty & handover" has almost no room left when this roof is on: its last row ends at 1081.4 px and the exporter allows 1082. In the test browser with font hinting switched on (Linux Chromium's default), a line on that page wraps for Commercial and Industrial customers, the row ends at 1087 px or lower, and the download is refused with "A selected page … does not fit its A4 sheet"; this happens with or without the roof. With hinting off it passes for every customer type. The commit before this change behaves the same in both modes; the page belongs to `experience.js` and `experience.css`, which this change does not touch.

## Checks

`qa/leakproof-page.test.cjs` (in the `test:browser` chain): content, the arithmetic of the rain figure, line counts of the facts, price tag, site strip, fit and marks for short and very long input, copies for the PDF and the Power Proposal (also from a page that lost its fit classes), a real export of the roof report, Document Studio locks and paths, the price basis through the picker, and the Terms line.

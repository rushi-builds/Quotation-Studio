# Sales & CRM: one customer counted once

How the Sales & CRM page counts, what it calls things, and the rules behind
both. Written for whoever changes this page next.

## One list of deals

A lead and the quotation made for it are the same sale. Every figure on the
page — the four cards, the monthly chart, the month's targets, the pipeline
steps, the team table — is read from one list (`crmDealBook` in
`assets/js/dashboard.js`), in which:

- a lead with its linked quotation is **one** deal;
- a quotation no lead points to is a deal of its own (accepted → Won;
  rejected, expired or archived → Lost; otherwise open);
- every deal is in exactly one of **Open**, **Won**, **Lost**, so the cards add
  up and the win rate is won ÷ all deals.

Before this, leads and quotations were added separately. Pressing
"Create quotation" on a 3 kWp lead turned one customer into two deals and
₹1.74 L into ₹3.48 L.

## One value per customer

In this order: the price of the linked quotation, else the value typed on the
lead, else an estimate from the size (kWp × ₹58,000). `crmLeadValue` for a lead,
`crmProposalQuoteValue` for a quotation. The Reports page uses the same two
functions, so a customer shows the same rupee figure on both pages.

A quotation's price is `quoteSnap.grossPrice`. Until now every quotation was
valued at the size estimate, whatever it actually quoted.

## Linking

"Create quotation" links the new quotation to its lead. A quotation started in
the Studio is not linked to anything. When such a quotation has the same
customer name as a lead, the Overview says so and **Pipeline & Targets** offers
"Link this quotation" on that row.

- Linking always asks first and says what will happen to the stage.
- The stage only moves forwards: an accepted quotation makes the lead Won; an
  open quotation moves an early lead to Quoted.
- "Unlink" is in the customer's 360° sheet, next to the quotation. It deletes
  nothing.

Names are compared, never merged silently: two customers can share a name.

## The same mobile number

One mobile number is nearly always one customer. Both servers compare the last
ten digits of the phone and WhatsApp numbers, so `+91 98220 12345`,
`98220-12345` and `09822012345` are the same number.

`POST /api/crm/leads` with a number that is already on a lead answers **409**:

```json
{
  "error": "This mobile number is already on lead LD-001. Open that lead, or save this one as a separate lead.",
  "code": "duplicate_lead",
  "duplicate": { "id": "ld_…", "leadCode": "LD-001", "name": "Rajesh Kulkarni", "stage": "New", "assignedName": "Amit" }
}
```

- An open lead is preferred over a Won or Lost one with the same number.
- When the caller may not open that lead, `id` and `name` are empty: they learn
  that the lead exists, its code, its stage and who holds it — nothing about
  the customer.
- Sending the same request with `"allowDuplicate": true` saves a second lead
  and writes "Saved as a separate lead: LD-001 has the same mobile number" on
  its timeline.
- The website form, the webhooks and the CSV import join the existing lead or
  skip the row, as before — now also when the number is written differently.

On the page the lead form names the existing lead while the number is being
typed. Pressing Save then asks: **Open that lead** or **Save as a separate
lead**.

## The month's targets

"Won this month" is the calendar month in India time. A deal's won date is the
timeline entry that moved it to Won, else the quotation's acceptance date, else
the day it was created.

## Follow-up time

The follow-up box of the lead form shows and saves the reader's local time.
It used to be filled from the UTC text of the saved time, so in India every
edit-and-save moved the follow-up 5 h 30 min earlier.

Two default automation rules also set a follow-up, and that is intended: a new
lead from a marketing channel with no follow-up gets one in 2 hours, and a lead
that becomes Quoted gets one in 48 hours. Each leaves a line on the timeline.

## Channels

A channel's pill says what is known, not "Active" for everything:

| Pill | Meaning |
| --- | --- |
| Entered by hand | Referral, cold call and the like: there is nothing to connect |
| Page is live | The public enquiry page |
| API connected / Click-to-chat only | WhatsApp, with or without the Cloud API |
| Receiving leads | At least one lead has arrived through this channel's webhook |
| Connected / Not connected | Meta: whether a page token is saved |
| Not receiving yet | A webhook channel that has never delivered a lead |
| Switched off | Disabled in Settings → Connections |

The intake key is masked on the page; "Copy Webhook" copies it in full.

## Campaigns

A lead counts under one campaign at most: the one chosen on the lead; when
none was chosen, the campaign of the lead's channel that was running on the day
the lead came in. It used to count under every campaign of its channel.

Average cost per lead is ad spend ÷ the leads those campaigns brought, not ÷
every lead that came from an ad or web channel.

## Layout rules

- One label per action: "Create quotation" until a quotation is linked, then
  "Open quotation".
- On a phone (≤ 720 px) only the tab bar and the stage pills scroll sideways.
  Tables with buttons show each row as a small card; the lead list shows
  Customer, Est. Value and Stage, with the rest under the name.
- Finance and Reports borrow some `crm-*` class names. Every new rule that
  touches a borrowed name is scoped to `.crm-os-root` or to one of this page's
  dialogs, so those pages do not move.

## The page holds the CRM alone

Until 2026-12-12 the old Business Pulse page sat in the same panel, under the
CRM. A stylesheet rule hid it, but the browser still loaded and ran it on every
visit: eight scripts, five stylesheets and ten requests to the API of its own.
It is removed, with its photo (which was never fetched while the page was
hidden).

- `#panel-sales` holds `#crmOsRoot` and the import input, nothing else.
- The old script did three things for the rest of the dashboard. All three are
  in `dashboard.js` now:
  - A link that calls the page by its older name (`?panel=growth`) opens Sales
    & CRM. So does `?panel=sales`, whatever else the link carries.
  - The quotation analytics page is titled "Quotations · Analytics".
  - Home gets its records when the first page hands the signed-in user over.
    On that way in the dashboard starts without a request of its own, before
    Home's script has run, so its first load left Home out. The old script
    loaded the dashboard a second time, and that load filled Home. Now the
    first load waits for the page's scripts and then loads Home
    (`renderHome`). The dashboard loads its records once, not twice.
- `assets/js/pulse/` keeps the two helpers other pages use: `pulse-brand.js`
  (brand marks in Settings → Connections) and `quote-summary.js` (the
  quotation summary sheet), with `brand-icons/`.
- Buttons and fields inside `.crm-os-root` list Arial after Inter. That rule
  came from the old page's stylesheet and is kept in `dashboard.css`, so the
  page computes the same styles as before.
- The deleted files are listed in `qa/pr-scope-guard.cjs`
  (`RETIRED_PULSE_PATHS`). The guard fails while any of them is in the tree.

## Tests

- `qa/crm-one-customer.test.mjs` — the page in Chromium, in India time: one
  deal per customer, the quotation's price, the month's targets, the
  same-number question, the follow-up time, keyboard access, channel pills,
  no sideways scroll on a phone; and that the page holds the CRM alone, old
  links open it, the dashboard names no file that is missing, and Home has
  its records when the first page hands the user over.
- `qa/crm-leads-marketing.test.mjs` — the Worker's duplicate contract
  ("the same mobile number never makes a second lead by accident") and the
  older end-to-end flow.

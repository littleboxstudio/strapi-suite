# Refunds decoupled from returns — design

Status: for approval (2026-12-17). Revises `2026-11-11-ecommerce-design.md` (4.5 Returns, 4.12 A
return lowers the current total, 4.14 Refunds) and `2026-11-17-invoiced-refunds-design.md`.

Marks: **[Decision]** was asked by the store owner; **[Technical choice]** is mine, open to review.

## 1. Problem

Today a return has a financial effect: it raises the line's `returnedQuantity`, lowers the order
total and takes back its share of the order discount. The customer is left with an "overpayment"
(excess), and the returned product can only be refunded as **Overpayment**. Shipping, or any other
invoiced element, can only be refunded as **Invoiced value**. A refund has one scope only, so the
returned product and the shipping cannot be refunded together.

Real example (order 1024): product €1.00 + shipping €5.79 = €6.79, paid and invoiced. After the
product is returned, the modal offers €1.00 as Overpayment or €5.79 as Invoiced value, never €6.79.

## 2. Rules **[Decision]**

- **Returns and refunds are distinct operations.**
  - A **return** is about the goods only: units received back, restock, reason. It changes neither
    the total, the discount nor the payment status.
  - A **refund** gives money (or store credit) back for **elements** the admin picks: product units
    and shipping lines, in any combination, the whole order included. Its amount is the sum of the
    elements.
- A refund can exist without a return (lost parcel, goodwill) and a return without a refund
  (exchange, repaired product).
- The refund modal **suggests** the returned units not refunded yet, already selected; the admin may
  unselect them or add others.
- **[Technical choice]** Elements **not invoiced** (units of lines no invoice holds, shipping not
  invoiced while billing is inactive) are offered only on an order **paid in full** (the money held,
  net of refunds in flight, covers the total). A partly paid or over-refunded order gives no money
  back for elements it was not paid for; invoiced elements keep their own limit
  (`invoicedRefundable`), as before.
- **[Technical choice]** With billing active, shipping that is not invoiced is not offered: the modal
  says to invoice it first (`shippingNeedsInvoice`).

### Owner answers (2026-12-17)
- **Payment above the total** (duplicate transfer, an edit that lowered the total after payment):
  can still be given back as today, without a credit note **[Decision]**. It is a separate option in
  the modal, shown **only when** such an amount exists. Returns no longer create it.
- **Return without a refund:** the order stays Paid **[Decision]**. A **"Return to refund"** notice
  shows at the top of the order, in the style of the other notices **[Decision]**. **[Technical
  choice]** The notice is derived, never stored: it shows while some unit of a return (new returns)
  is not covered by an active refund, and goes away by itself once it is.
- **Free amount** (compensation that matches no element): still **not** allowed; a refund matches
  to the cent, as today **[Decision]**.

## 3. Model

### 3.1 Refundable elements
The modal lists the elements not refunded yet, in groups:

| Group | Elements | Effect on the total | Credit note |
|---|---|---|---|
| Per invoice (one table per issued invoice) | product units, shipping lines | derived adjustment (as INVOICED today) | one REFUND credit note, on request |
| **Not invoiced** | product units no invoice holds | the units leave the order (as returns used to) | none: they will never be invoiced |
| **Not invoiced** (shipping) | shipping lines not invoiced | derived adjustment | none |

- **Value of a unit:** what the customer effectively paid for it, by today's rules
  (`refundCreditLine` for invoiced units; `computeReturnShares` for units not invoiced, with their
  pro-rata share of the order discount). Refund and credit note match to the cent.
- **Units not invoiced** are offered only for lines that no invoice holds at all; a partly invoiced
  line is invoiced first **[Technical choice]** (`computeReturnShares` takes a held line's units
  from its invoice first).
- **Shipping not invoiced while billing is active:** not offered; the modal says "Invoice the
  shipping first" **[Technical choice]**: an adjustment on shipping still to invoice would make the
  next invoice charge more than the order is worth. Offered when billing is not active.
- A unit can be refunded once only (held by active refunds, as today).
- The value of units not invoiced comes from the server (`POST /orders/:id/refunds/quote`), so the
  modal shows exactly what the refund will store.

### 3.2 One kind of refund
- The `INVOICED` scope becomes the refund **by elements** (internal name kept, no data migration).
  `metadata` holds:
  - `items`: invoiced elements `{ invoiceId, index, quantity, value }` (as today);
  - `lines`: units not invoiced `{ orderLineId, quantity, value }` (new);
  - `shipping`: shipping lines not invoiced `{ shippingLineId, value }` (new).
- The derived adjustment (`invoicedRefundAdjustment`) counts the amount **less** `lines`; `lines`
  lower the total through the units that leave (3.3).
- The credit note of such a refund documents its invoiced part only (`creditableAmountOf`).
- The `EXCESS` scope is kept only for a payment above the total (2).

### 3.3 Refunded units not invoiced
- **[Technical choice]** They leave the order the way returns used to: a `REMOVAL` row in
  `order_return` linked to the refund (`refundId`), the line's `returnedQuantity` goes up (the field
  now means "units taken out of the order") and the share of the discount leaves the stored discount
  (`computeReturnShares`, recorded on the row).
- One idempotent step, `syncRemoval`, keeps them in step with the refund: a holding refund
  (PENDING, PROCESSING, COMPLETED, not removed) has its units out; a failed or removed refund has
  them back (`cancelledAt` on the row). Called wherever a refund's status changes, in the same
  transaction. A Stripe refund completed late whose units were used meanwhile raises the existing
  `REFUND_ELEMENTS_CONFLICT` review flag.
- All the code that already handles `returnedQuantity` (totals, invoicing, editing, promotions) is
  reused: the reason for this choice.

### 3.4 Returns
- Kinds of `order_return` rows: `PHYSICAL` (new returns), `REMOVAL` (3.3), none (legacy returns,
  both at once).
- New returns change neither `returnedQuantity`, the total, the discount nor the payment status.
- Units physically returned are read from the rows (PHYSICAL and legacy) and are used to:
  - cap what may still be returned (shipped − already returned);
  - suggest units in the refund modal;
  - the "Return to refund" notice (2).
- A return of refunded units is no longer refused (`UNITS_REFUND_CREDITED`): the customer may send
  the product back after the refund.
- The **Return** credit note is no longer offered for new returns (they take nothing out of the
  order); crediting goes through the refund. Legacy returns keep it.

## 4. Admin

- **Refund modal:** no "What is refunded" choice unless there is a payment above the total. It shows
  the groups of 3.1 with checkboxes and quantities, the selected total (read only), method, reason
  and description. Returned units not refunded come selected.
- With a payment above the total, the choice between "Order elements" and "Payment above the total"
  (today's EXCESS flow).
- **Register return modal:** no values to refund; units, restock and reason only.
- **Notice at the top of the order:** "Return to refund", with a link to the refunds, while returned
  units have no refund (2).

## 5. Existing data

- **[Technical choice]** No migration. Legacy returns keep the financial effect they had
  (`returnedQuantity` already up, total already lower) and the excess they created can still be
  refunded as "Payment above the total".
- Legacy `INVOICED` refunds stay valid (they only have `items`).

## 6. Out of scope
- Free-amount refunds.
- Changing the correction, shipping or annulment credit notes.
- Stock: a refund never moves stock (as today); a return does.
- Stripe: still one refund per payment; a refund by elements is never split across payments.

## 7. Risks
- **3.3 is the delicate part:** a refund now changes stored order data (`returnedQuantity`,
  discount) and must give it back when it fails or is removed. Dedicated tests: failed Stripe,
  Stripe completed after failing, removal.
- Current tests that expect a return to lower the total change their expectation.

## 8. Tests
- Domain: physically returned units, unrefunded returned units, adjustment without `lines`,
  creditable amount, fulfillment with units taken out.
- Service: a return without financial effect; a mixed refund (product + shipping, invoiced and not)
  with the right total and payment status; revert on failure and removal; the credit note of a mixed
  refund (invoiced part only).
- Admin: refund form (selection, suggestion from returns) and return form.

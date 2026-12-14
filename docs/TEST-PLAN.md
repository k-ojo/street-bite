# StreetBite V1 test plan

## Web smoke tests

- [ ] API health endpoint responds with `{ "ok": true }`.
- [ ] Seed menu appears in staff menu and customer ordering page.
- [ ] Create a phone order with multiple line items.
- [ ] Reject order submission without customer name, phone or items.
- [ ] Order total equals sum of item price × quantity.
- [ ] Customer is created or updated by phone number.
- [ ] Status can progress through pending, confirmed, preparing, ready and completed.
- [ ] Menu availability toggle hides unavailable item from customer page.
- [ ] Customer can submit an online order.
- [ ] Dashboard summary updates after order creation.

## Android manual tests

- [ ] Permission request appears for phone state.
- [ ] Android 13+ notification permission is requested.
- [ ] A missed call (ringing then idle, never answered) does not prompt.
- [ ] An answered incoming cellular call prompts after hang-up.
- [ ] A connected outgoing cellular call prompts after hang-up.
- [ ] Create order action opens the web app's phone-order form.
- [ ] No order action dismisses the notification and does not create an order.
- [ ] No microphone or call-log permission is requested.
- [ ] Repeat tests after reboot and with the screen off; note manufacturer-specific behaviour.

## Known edge cases to investigate

- Dual-SIM devices and concurrent calls.
- Calls placed through Bluetooth/car systems.
- OEM battery restrictions and process termination.
- Android versions and manufacturer-specific delivery of the phone-state broadcast.
- Duplicate broadcasts or call-waiting transitions.

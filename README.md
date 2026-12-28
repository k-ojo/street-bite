# StreetBite V1

A restaurant order-management MVP with a customer ordering page and an Android companion that prompts staff after a completed mobile call.

## V1 features

- Staff overview with today's orders, active orders and sales summary.
- Phone/staff order creation with customer details, pickup/delivery, menu items, quantities, payment method and notes.
- Order list with search and status updates.
- Menu creation, availability toggle and deletion.
- Customer directory (customers are created/updated when an order is placed).
- Public customer ordering page at `/order`.
- Android companion: detects a mobile call that reached `OFFHOOK` and then returns to `IDLE`; displays a notification with **Create order** and **No order** actions. For incoming calls it reads the caller's number and the order form opens pre-filled with it (and with the name and address when the number matches a saved customer).

## Important scope and limitations

- No audio recording, microphone access or call-log permission is used.
- Reading the caller's number needs Android's **Call log** permission (the app asks for it, together with Phone and Notifications). Google Play restricts that permission, so install the APK directly on the restaurant's phones instead of publishing it. Withheld numbers, outgoing calls and app calls such as WhatsApp have no number to read; staff type it in. The number travels to the web app in the page address, so it can appear in that browser's history.
- The call integration is for cellular/mobile telephony calls, not WhatsApp or other VoIP calls.
- Android background delivery varies by manufacturer and OS version. Validate on the actual target phones. This is a prototype integration, not a guarantee of delivery on every device.
- Staff sign in with a username and password. The customer page at `/order` stays public. There is no online payment gateway, SMS/WhatsApp messaging, printer integration, stock management or cloud deployment. Before going public, add HTTPS, backups and privacy controls, and review the limits listed under Staff accounts and roles.
- The example menu and prices are sample data. Replace them with the restaurant's approved menu and prices.

## Staff accounts and roles

Set `JWT_SECRET` (32+ characters), `OWNER_USERNAME` and `OWNER_PASSWORD` (8+ characters) in `server/.env`. On first start the server creates the owner account. The owner can then add staff on the **Team** page.

| | Owner | Cashier | Kitchen |
|---|---|---|---|
| See orders | yes | yes | yes (no phone, address or payment details) |
| Change order status | all statuses | all statuses | confirmed / completed only |
| Create orders, record payment | yes | yes | no |
| Overview numbers, customers | yes | yes | no |
| Add, edit, remove menu items | yes | no | no |
| Manage staff accounts | yes | no | no |

The server enforces every rule. The screen only hides what a role cannot use. Customers place orders from `/order` without an account (always recorded as online and unpaid).

## Payments (Paystack)

Set `PAYSTACK_SECRET_KEY` in `server/.env` (start with the **test** key, `sk_test_...`) and restart. Amounts are charged in GHS.

| Who places the order | What happens |
|---|---|
| Customer on `/order` | The order is saved as **pending** and the customer goes to Paystack checkout (Mobile Money or card). When Paystack confirms the payment, the order becomes **confirmed**. |
| Staff, "Send a Mobile Money prompt" | The order is saved as pending and a Mobile Money prompt goes to the customer's phone. It becomes confirmed when the customer approves. |
| Staff, "Paid in cash" | Paid and confirmed straight away. |
| Staff, "Pay later" | Stays **pending**. In the Orders list use **Ask to pay** or **Cash received** later. |
| Staff, "Part in cash now, the rest by Mobile Money" | The cash typed in is recorded and confirms the order. The Mobile Money prompt then opens for the balance. |

**Part payments.** A customer can pay in more than one go, for example part by Mobile Money and the rest in cash, or the other way round. Each order keeps a list of every amount received, so it always shows what is paid and what is still owed.

- **Ask to pay** has an amount box (it starts at the balance). Lower it to charge only part by Mobile Money.
- **Cash received** also has an amount box. Type less than the balance to record part cash.
- After a part payment the order shows `paid 50.00 / owes 81.00`, and its status note reads **part paid**. When the balance reaches zero it reads **paid · cash + momo**.
- Receiving any money confirms a pending order (a deposit counts). If you would rather wait for the full amount, set `CONFIRM_ON_PART_PAYMENT` to `false` near the top of the payments section in `server/src/index.js`.
- A Paystack payment is checked against the amount that was asked for in that prompt, not the order total.
- An order can still be paid in cash after it is completed (pay on delivery). The Mobile Money prompt is blocked once an order is completed or cancelled.
- The kitchen never sees payment amounts or balances.

The kitchen only sees **Complete** on confirmed (paid) orders. Staff can still pick a status by hand.

How payments are trusted: the server never believes the browser or the webhook body. It asks Paystack directly whether the reference was paid, for the right amount in GHS, and only then confirms the order.

- **Webhook (recommended once deployed):** in the Paystack dashboard set the webhook URL to `https://YOUR-DOMAIN/api/payments/webhook`. It needs a public address, so it won't reach `localhost`.
- **On localhost** it still works: the customer's return from checkout, and the staff screen's checking every few seconds, confirm the payment without a webhook.
- Test mode uses Paystack's test Mobile Money numbers and cards (see Paystack's documentation). No real money moves.
- Money received but order not confirmed (for example a payment for the wrong amount) is logged on the server and left pending for staff to resolve. Refunds are done from the Paystack dashboard.

Known limits: the session token is kept in browser storage, failed-login limiting is in memory (resets on restart, one server only), and public order placement has no rate limit yet.

## Requirements

- Node.js 20.19 or newer
- MongoDB Community Server running locally, or a MongoDB Atlas connection string
- Android Studio (current stable) with Android SDK 35 and Kotlin support
- Android 8.0+ phone for the companion; Android 13+ requires notification permission

## 1. Start MongoDB

Start your local MongoDB service. The default connection string is:

`mongodb://127.0.0.1:27017/streetbite`

Alternatively create `server/.env` from `server/.env.example` and set `MONGODB_URI` to your Atlas connection string.

## 2. Install and run the web app

From the project root:

```bash
npm install
npm run install:all
cp server/.env.example server/.env
cp client/.env.example client/.env
npm run seed --prefix server
npm run dev
```

The staff dashboard is at `http://localhost:5173/` and the customer ordering page is at `http://localhost:5173/order`.

If `npm run seed` is run before the `.env` is configured, it uses the local default MongoDB URI.

## 3. Test the web app

1. Open the staff dashboard.
2. Go to **Menu management** and add or disable a menu item.
3. Select **New phone order**.
4. Enter a test customer name and phone number; select menu items and quantities.
5. Save the order. It should appear under Orders and on the Overview page.
6. Change the order status from `pending` to `confirmed`, `preparing`, `ready`, then `completed`.
7. Open `/order` in another browser tab, add items to the cart and submit an online order. It should appear in the same staff order list with channel `online`.
8. Visit Customers; the test customer should appear there.

Suggested test data: `Test Customer`, `0240000000`, pickup, one Jollof rice with chicken. Use clearly fake test details, not real customer data.

## 4. Build and install the Android companion

1. Open the `android/` folder in Android Studio.
2. Allow Gradle sync and install Android SDK 35 if prompted.
3. Run the `app` configuration on a physical Android phone.
4. Grant **Phone** permission and **Notifications** permission when prompted.
5. Keep the companion installed. Check Android Settings → Apps → StreetBite Calls → Notifications are enabled. If the phone has battery optimization controls, allow background activity for testing.

The helper screen uses the same look as the website: kraft background, white paper cards, red "stamp" labels and the typewriter font. Each permission shows a stamp (**ALLOWED** or **NOT YET**) that updates when you come back from the permission dialog, so you can see at a glance what is missing. Fonts are Special Elite (Apache 2.0) and DM Mono (SIL Open Font License), bundled in `android/app/src/main/res/font/`. Colors live in `res/values/colors.xml` and match `client/src/style.css`.

### Test the real call event

Use a second phone to call the Android test phone. Answer the call, speak briefly, then hang up. After the call ends, StreetBite should display a notification asking whether the call resulted in an order. Tap **Create order**; the browser should open the staff app with the new phone-order form. Tap **No order** to dismiss without creating an order.

A missed call that never reaches `OFFHOOK` should not prompt. Outgoing cellular calls that connect should prompt when they end.

### Emulator note

An Android emulator can help test the UI and permission flow, but real cellular call-state behaviour must be tested on a physical phone with an active SIM. The Android helper opens `http://10.0.2.2:5173` when running in the standard emulator. For a physical phone, replace that host in `MainActivity.kt` with the development computer's LAN IP address, ensure both devices are on the same Wi-Fi, and allow the Vite dev server through the computer firewall. For a deployed HTTPS web app, replace it with the deployed URL.

## 5. Verify the API

```bash
curl http://localhost:5000/api/health
curl http://localhost:5000/api/menu
curl http://localhost:5000/api/orders
```

## API overview

- `GET /api/health`
- `GET /api/menu?all=true`
- `POST /api/menu`, `PATCH /api/menu/:id`, `DELETE /api/menu/:id`
- `GET /api/customers`, `POST /api/customers`
- `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders`
- `PATCH /api/orders/:id/status`, `PATCH /api/orders/:id/payment`
- `GET /api/reports/summary`

## Suggested next production steps

1. Add staff authentication and role-based access (owner, cashier, kitchen).
2. Add server-side authorization to every staff-only API route.
3. Add order editing, refunds/cancellation audit trail and receipt printing.
4. Add online payment integration only after choosing a Ghana-supported provider.
5. Add automated tests, API rate limiting, structured logs, backups and HTTPS deployment.
6. Review Google Play policy and Android background/permission behaviour before distribution.

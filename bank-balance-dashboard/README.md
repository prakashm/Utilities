# Checking Balance & Bill Cashflow Dashboard

A private, self-hosted checking account planner that tracks upcoming bills (credit cards, home/mortgage payments, HOA dues, utilities, insurance, auto, subscriptions) alongside scheduled deposits so you always know **how much money must stay in your checking account** and **when cash dips occur**.

![Checking Balance Planner Dashboard](docs/dashboard-screenshot.png)

---

## Contents
- [1. Starting the Dashboard](#1-starting-the-dashboard)
- [2. First-Time Setup & Sample Data](#2-first-time-setup--sample-data)
- [3. Daily Workflow: Reviewing & Maintaining Your Balance](#3-daily-workflow-reviewing--maintaining-your-balance)
- [4. Adding Bills & Deposits by Category](#4-adding-bills--deposits-by-category)
- [5. Editing & Saving Data for Each Month](#5-editing--saving-data-for-each-month)
- [6. Securing Your Data with a Master Password](#6-securing-your-data-with-a-master-password)
- [7. Backups, Importing & Troubleshooting](#7-backups-importing--troubleshooting)
- [8. Running Automated Tests](#8-running-automated-tests)

---

## 1. Starting the Dashboard

### Option A: Run with Docker (Recommended for Always-On Local Hosting)
Requires Docker Desktop (or Docker Engine + Compose).

```powershell
cd d:\apps\Utils\bank-balance-dashboard
docker compose up -d --build
```

Then open **[http://localhost:4173](http://localhost:4173)** in your browser.

To stop or view logs:
```powershell
docker compose logs -f
docker compose down
```

Or run directly with `docker build` / `docker run`:
```powershell
docker build -t bank-balance-dashboard .
docker run -d --name bank-balance-dashboard -p 4173:4173 -v d:\apps\Utils\bank-balance-dashboard\data:/app/data bank-balance-dashboard
```

### Option B: Run Directly with Node.js (No Installation Needed)
Requires Node.js 22+ (`npm install` is not needed — there are zero third-party packages).

```powershell
cd d:\apps\Utils\bank-balance-dashboard
npm start
```

Then open **[http://127.0.0.1:4173](http://127.0.0.1:4173)** in your browser.

---

## 2. First-Time Setup & Sample Data

- All data is stored locally in `data/ledger.json`.
- **Automatic First-Run Demo Migration:** If `data/ledger.json` does not exist when the app starts for the first time, [docker-entrypoint.sh](file:///d:/apps/Utils/bank-balance-dashboard/docker-entrypoint.sh) and [server.js](file:///d:/apps/Utils/bank-balance-dashboard/src/server.js) automatically move `data/ledger.json.demo` into `data/ledger.json` (or seed from `/app/seed/ledger.json.demo` inside a fresh Docker volume).
- **Start with Your Own Clean Slate:** In the top demo banner, click **`Clear Demo Data`** to remove the sample entries and enter only your own bills, or click **`Keep & Customize`** to edit the sample items.

---

## 3. Daily Workflow: Reviewing & Maintaining Your Balance

1. **Enter Your Checking Balance & Safety Cushion:**
   - Type your actual bank balance in **Current Available Balance** (or use the quick-adjust chips like `+$500` / `-$100`).
   - Set your **Target Safety Cushion** (for example, `$1,000` minimum buffer you never want to drop below).
2. **Read the Required Checking Fund Card:**
   - **Funded (`+$X`)**: Your checking account covers every unpaid bill in the selected window plus your safety cushion.
   - **Needs `$X` w/o Deposits**: Your current balance alone is below bills + cushion, but scheduled paychecks keep your account above your cushion.
   - **Transfer `$X` In**: Even after scheduled deposits, your balance will dip below your safety cushion on the date shown — transfer at least `$X` into checking before that date.
3. **Inspect the Daily Balance Chart & Schedule:**
   - Switch horizons in the top bar (**`Rest of Month`**, **`14 Days`**, **`30 Days`**, **`60 Days`**, **`Full Month`**).
   - Hover over the **Daily Running Balance Projection** chart to see exact balances (**With Deposits** vs. **Bills Only**) and the bills due on any date.
4. **Mark Bills Paid as They Clear:**
   - Click **`Mark Paid`** (or **`Mark Received`** for deposits) in **Upcoming Due Dates**.
   - With **`Adjust checking balance on Paid`** checked, marking a bill paid automatically subtracts its amount from your checking balance (and unchecking it reverses the adjustment). Uncheck that toggle if you prefer updating your checking balance manually from your bank app.

---

## 4. Adding Bills & Deposits by Category

### Using the Dashboard Form
1. Click **`+ Add Bill / Deposit`** in the top bar.
2. Optionally click a **Quick fill** button (`Credit Card`, `Home / Mortgage`, `HOA Dues`, `Utility`, `Paycheck`) to pre-populate defaults.
3. Choose:
   - **Type**: `Expense / Bill (Outflow)` or `Income / Transfer In (Inflow)`
   - **Category**: Credit Cards, Home / Mortgage, HOA, Utilities, Insurance, Auto / Transport, Subscriptions, Income / Deposit, or Other
   - **Frequency & Due Date**:
     - **Monthly**: enter **Day of Month (1–31)** (e.g., `11` for `$1,000`, `15` for `$2,000`). Days like `31` automatically adjust to `28`/`29`/`30` in shorter months.
     - **Quarterly / Annual**: enter **Day of Month** + **Next / Anchor Date** (sets which month the cycle starts).
     - **Bi-weekly / Weekly / One-Time**: enter **Next / Anchor Date** (or **Due Date**).
4. Click **`Save Item`**.

### Supported Categories Reference (UI & JSON)

| Category | UI Label | `category` Key (JSON) | Typical `type` |
| :--- | :--- | :--- | :--- |
| Credit Cards | Credit Cards | `credit_card` | `expense` |
| Home / Mortgage / Rent | Home / Mortgage | `home` | `expense` |
| HOA Dues / Assessments | HOA | `hoa` | `expense` |
| Electric, Gas, Water, Internet | Utilities | `utilities` | `expense` |
| Auto / Home Insurance | Insurance | `insurance` | `expense` |
| Car Loan / Transport | Auto / Transport | `auto` | `expense` |
| Streaming / Software | Subscriptions | `subscriptions` | `expense` |
| Paychecks / Transfers In | Income / Deposit | `income` | `income` |
| One-Off / Miscellaneous | Other | `other` | `expense` |

---

## 5. Editing & Saving Data for Each Month

Credit card statements and utility bills vary every month. Each month is saved independently without overwriting future or past months:

1. **Switch Months:** Use the **Selected Month Plan** bar (`◀`, month picker, `▶`, **`This Month`**) or click any month card in the 4-month overview strip.
2. **Edit a Single Month's Amount Inline:**
   - In **Upcoming Due Dates**, type the new dollar amount directly into the row's **Amount** box.
   - That change saves **only for that month** (`Edited Mon YYYY` badge appears). Click **`↺`** next to the amount anytime to revert that month back to the recurring default.
3. **Edit Due Date, Notes, or Skip One Month:**
   - Click **`Edit`** on a row in **Upcoming Due Dates** or **Monthly Calendar**.
   - Keep **`This month only`** selected to change the amount, due day, notes, autopay, or check **`Skip / pause for this month only`**.
   - Switch to **`All months (default)`** only when you want to change the permanent recurring rule.
4. **Save or Carry Over Monthly Balances:**
   - Edit **Starting Balance** / **Target Safety Cushion** while viewing any month and click **`Save Month Plan`** (also auto-saves as you type).
   - Unsaved future months automatically display a **Projected carryover** starting balance from the prior month. Click **`Use Carryover`** to clear a saved future snapshot and return to dynamic carryover.
   - Click **`Copy Prev Month`** to copy custom bill overrides from the previous month into the selected month.

---

## 6. Securing Your Data with a Master Password

To protect sensitive financial data stored in `data/ledger.json` at rest:

### Enable Encryption
1. Open the dashboard and click **`🔓 Encrypt Data`** in the top bar.
2. Enter and confirm a **Master Password** (minimum 8 characters) and click **`Enable Encryption`**.
3. `data/ledger.json` is immediately encrypted on disk (no plaintext data remains).

### Unlocking, Locking & Managing Encryption
- **On Restart or After Locking:** The dashboard opens to a **Vault Locked** screen and blocks API reads (`423 Locked`) until you enter your master password.
- **Lock Anytime:** Click **`Lock`** in the top bar to wipe the key from memory immediately.
- **Rotate Password / Disable Encryption:** Click **`🔒 Encrypted`** in the top bar to change your master password, download an encrypted backup, or remove encryption (requires confirming your current master password).

### How Encryption Works
- **One-Time Encryption on Every Save:** Each write generates a fresh 256-bit random `scrypt` salt (`N=65536`, `r=8`, `p=1`), a fresh one-time 256-bit Data Encryption Key (DEK), and fresh 96-bit AES-256-GCM IVs ([cryptoVault.js](file:///d:/apps/Utils/bank-balance-dashboard/src/cryptoVault.js)).
- **Brute-Force Protection:** 3+ failed unlock attempts trigger an exponential cooldown delay.
- **No Password Recovery:** Your master password is never saved to disk. Keep it in a password manager — if lost, encrypted data cannot be recovered.

---

## 7. Backups, Importing & Troubleshooting

- **Export Backup:** Click **`Export`** in the top bar. If encryption is enabled, you can choose to download either an **encrypted** backup file or a decrypted JSON copy.
- **Import Backup:** Click **`Import`** and select a `.json` backup. Encrypted backups prompt for the backup file's master password before importing.
- **Edited `data/ledger.json` manually?** Refresh the browser tab (`F5`) so the UI reloads the file from the server.
- **Can't see encryption buttons after updating?** Restart `npm start` (or `docker compose up -d --build`) and hard-refresh the browser (`Ctrl+F5`).

---

## 8. Running Automated Tests

```powershell
cd d:\apps\Utils\bank-balance-dashboard
npm test
```

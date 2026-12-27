# Set up your Google Sheet

Do this on a computer. Use a **new, blank sheet**. If you use one that has data, make a copy first: tabs whose names the app needs are renamed to "Old ...".

## 1. Add the script
1. In the sheet, choose **Extensions, Apps Script**. Always open it from this menu, because that is what attaches the script to the sheet.
2. Delete what is there, paste in all of [sheet-script.js](https://github.com/Pana1v/pocket-ledger-releases/raw/main/downloads/sheet-script.js) and save.
3. Pick `setup` next to **Run** and press **Run**. Google warns that the app is not verified, because it is your own script. Choose **Advanced**, go to the project, and allow it.

## 2. Deploy it
1. Choose **Deploy, New deployment**. Click the gear and pick **Web app**.
2. Set **Execute as** to **Me** and **Who has access** to **Anyone**.
3. Press **Deploy** and copy the **Web app URL**. It ends in `/exec`.

"Anyone" is needed because the apps do not sign in to Google. They must send your secret key instead, and nothing can be read or changed without it.

## 3. Connect your devices
1. Reload the sheet. A **Pocket ledger** menu appears next to Help.
2. Choose **Pocket ledger, Connect the phone** and paste the Web app URL.
3. **Phone:** scan the code, open the page and tap **Open the app**, then **Connect**.
4. **Computer, or a phone that already has payments in it:** choose **Copy the line instead**, then paste it in the app at **Accounts, settings icon, Connect a sheet**.

The code works once and lasts ten minutes. The line does not run out, so **treat it like a password**. If someone else has seen it, choose **Pocket ledger, Disconnect every device** and connect again.

## The tabs

| Tab | What it holds |
|---|---|
| Entries | One row for every movement of money, **From** one place **To** another |
| Accounts | Banks, cash, deposits, investments, loans, cards and people you lent to, with interest rates |
| Categories | Spending and income names, budgets, and words that sort payments for you |
| Settings | The month your year starts in, and years to look ahead |
| Overview, Dashboard, months | Worked out from the tabs above. Do not type in these |
| Log | What each device changed |

You can edit, sort and filter the first four, and add your own columns. Leave the headings and IDs as they are.

| What happened | From | To |
|---|---|---|
| Spent | your account | a spending category |
| Earned | an income category | your account |
| Saved or invested | your account | the deposit or investment |
| Lent | your account | the person |
| Paid a card bill or loan | your account | the card or loan |

## Update the script later
Paste in the new file and save. Then choose **Deploy, Manage deployments, Edit**, set **Version** to **New version**, and deploy. The address stays the same.

# Setting up Gmail access (once)

Central Station reads Gmail through Google's official Gmail API. Google only lets an app do that with an OAuth client, and Central Station deliberately ships without one: every person uses a client from their own free Google Cloud project. Nobody else, including the author, is involved in your sign-ins, and no shared quota or verification applies.

You do this once. The same client then works for every Gmail account you add (yours, family members' and so on).

## 1. Create a project and turn on the Gmail API

1. Open [Google Cloud Console](https://console.cloud.google.com/) and sign in with any Google account.
2. Create a new project (top bar, project picker, New project). Any name works, for example "Central Station".
3. Open **APIs & Services > Library**, search for **Gmail API** and press **Enable**.

## 2. Configure the Google Auth Platform

Open **Google Auth Platform** (APIs & Services > OAuth consent screen leads there too).

1. **Branding**: app name (for example "Central Station"), your support e-mail and a developer contact e-mail. Save.
2. **Audience**: user type **External**. Add every Gmail address you will use as a **test user**.
3. **Data access**: add the scope `https://mail.google.com/` (needed to delete messages for good and to empty Trash).

## 3. Create the client

1. **Clients > Create client**.
2. Application type: **Desktop app**. Name it anything.
3. Copy the **Client ID** and **Client secret**.

In Central Station: Settings > Accounts > Google set-up > paste both > Save. They are stored encrypted on your computer.

## 4. Keep sign-ins from expiring (recommended)

While the app is in **Testing**, Google ends every sign-in after 7 days and Central Station will ask you to sign in again. To avoid that, go to **Audience** and press **Publish app** (status **In production**). You do not need Google's verification for personal use. On first sign-in Google shows a "Google hasn't verified this app" screen: choose **Advanced > Go to Central Station (unsafe)**. It is your own app.

If **Publish app** stays greyed out, check that every Branding field is saved and reload the page. If it still cannot be published you can stay in Testing; you will just sign in again once a week.

## Limits

An unverified app can be used by up to 100 Google accounts. Central Station itself sets no limit on the number of accounts.

## Adding an account

Settings > Accounts > **Add Gmail** (or **Add account** at the bottom of the accounts column). Your browser opens Google's sign-in page; choose the account and allow access. Central Station receives a sign-in for this computer only and never sees your Google password.

To remove access completely, remove the account in Central Station and, if you like, remove the app at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

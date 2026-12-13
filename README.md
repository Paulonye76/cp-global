# CP Global

Your name deserves to be found on Google. Individuals create a profile, verify their face, pick a tier and publish a search-friendly page at /username.

## Run

    npm install
    cp .env.example .env   # or set the variables in Render
    npm start

Node 18 or newer. Without DATABASE_URL, data is stored in ./data (db.json and photos).

## Layout

    server.js          routes, auth, tiers, referrals, Paystack payments, stories, analytics,
                       AI bio helper, admin, SEO (sitemap, robots, JSON-LD)
    store.js           storage layer (JSON file, or Postgres when DATABASE_URL is set)
    legal.js           Terms, Privacy, Refund, Disclaimer text
    views/             EJS templates
      head, foot       shared layout, header and footer
      home, how, features, plans, faq, about, contact      public pages
      auth, welcome                                         sign up, log in, onboarding
      dashboard, profile-edit, publish, publish-form        member area
      pay, stories, story-edit, story, analytics                payments, stories, analytics
      verify, notifications, qr, referrals, settings, security, support, ticket
      profile, discover, pcard                              public profile and search
      takedown, legal                                       correction process, legal pages
      admin*                                                admin console (users, verification, payments, settings)
    public/
      style.css        single stylesheet
      app.js           client behaviour
      verify.js        live face verification
      geo.json         countries and cities
      img/             logo, mark, icons

## Environment

See .env.example. Admin logs in with ADMIN_EMAIL and ADMIN_PASSWORD; no admin sign-up exists.

## Profile features

- Visibility: a page can be live and listed, or live and link-only (noindex, left out of Discover and the sitemap).
- Skills (Tier 2 and 3), page colors (Tier 2 and 3), custom Google title and description (Tier 3).
- Interests (Tier 2 and 3) and a life timeline of up to 8 entries (Tier 3).
- A Google result preview on the analytics page, and Download my data in security settings.
- Stories with reading time, analytics, and a Google readiness checklist on the analytics page.
- Profile pages carry ProfilePage and Person structured data.
- Every page has a Report this page link that opens the correction form with the page filled in.
- Admin: an Activity tab logs what admins did (suspend, verify, settings, broadcast, tickets, takedowns).

## Mobile

The layout has been checked at 320, 360, 390, 768 and 1280 px with no sideways scrolling. Inputs are 16px on phones so iPhones do not zoom, and touch targets are at least 40px.

## Plans

Tier 1 is free and never expires. Tier 2 unlocks with referrals. Tier 3 is paid with Paystack, monthly or yearly, in naira for Nigeria and US dollars elsewhere. Prices are set in the admin settings. Tier 3 does not renew by itself: when the paid period ends the page shows Tier 1 until the user pays again.

## Paystack setup

1. Set PAYSTACK_SECRET_KEY on the Render service.
2. In the Paystack dashboard, set the webhook URL to BASE_URL/pay/webhook. The callback is sent with each payment, so nothing else is needed.
3. US dollar payments only work if USD is enabled on your Paystack account. If it is not, users outside Nigeria will see an error at checkout.
4. Payments appear in the admin console under Payments.

## AI bio helper

Set GROQ_API_KEY. Members then see Improve with AI under their bio. It is limited to 12 uses an hour per user and never adds links.

## Deploy

Push to the GitHub repo connected to the Render service. Render runs npm start.

## History

This tree is the original app with patches cp-global-1 to cp-global-14 applied in order, then: Tier 1 made free with no 3-day limit, Paystack payments, stories, analytics and the AI bio helper added.

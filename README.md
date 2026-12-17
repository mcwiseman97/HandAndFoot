# Hand & Foot

A clean, phone-first Hand & Foot card game for friends and family. Everyone plays on their own phone, and the game stays in sync between devices. Players can install it to their home screen like an app and get a notification when it's their turn.

## What it does

- **Player profiles with a 4-digit PIN.** Tap your name, enter your PIN, and you're in. You can change your PIN from the menu.
- **2-player or 4-player games.** With 4 players, choose partners (seats across from each other) or everyone for themselves.
- **Spin to grab your cards.** At the start of each round, everyone spins a wheel (18–26) to "grab" their cards. Landing on exactly **22** (an 11-card hand plus an 11-card foot) earns **+100** for your team.
- **Books keep growing.** You can add cards to a finished book, or start a new meld of a rank you already have. Wilds can't go on a clean book, because that would turn it dirty.
- **Going down is guided.** Melds you lay down before your team is down are "staged" with a progress bar toward the round minimum (50 / 90 / 120 / 150). Once you reach the minimum they're committed automatically. You can take staged melds back, or put the pile back if you picked it up.
- **Picking up the pile.** Select two natural cards that match the top card and tap the pile. You take the top 7 cards, and the top card plus your two cards start a new meld.
- **Requirement tracker.** Each team shows its progress on the 7s book, 2 clean books and 2 dirty books it needs before going out.
- **Scoring and four rounds.** After each round you get a breakdown: books, cards on the table, going out, the perfect-grab bonus and cards left in hand. Running totals carry across all 4 rounds.
- **Installable app.** It works offline as an app shell, has its own home screen icon, and shows a badge with the number of games waiting on you.
- **See what changed.** When it's your turn, a recap shows what the other player just did, and the melds they touched are tagged **New**.
- **Helpful hints.** Cards that fit a meld you already have get a gold dot. Tap one of your melds to add all your matching cards at once. A banner tells you when you're able to go out.
- **Celebrations and reactions.** Confetti when you finish a book or win, plus quick emoji reactions (👍 😂 🔥 …) that pop up on the sender's seat.
- **End-of-game summary.** Every round's score for each side, the final totals, an expandable breakdown of each round, and a one-tap **Rematch**.
- **Your record.** Finished games are kept in their own list on the home screen, along with your win–loss record.
- **Practice vs computer.** Play a full game against Rook, a computer opponent, any time. Practice games stay on your device, work offline, and don't count toward your record.
- **A real card table.** Printed-style cards (corner indices, court cards, jokers), a fanned hand, melds shown as little card spreads with Clean/Dirty ribbons, a hand-thrown discard pile, and cards that glide to where they're played.
- **Table & cards settings.** Four felt colors, four card-back designs, fanned or grid hand, and sound effects (synthesized card snaps, book chimes, a wheel ratchet). Double-tap a card to select every card of that rank.
- **History.** Head-to-head records against each person (or partner pairing) you play: wins and losses, point difference, average score, biggest win, and every game with its final score.
- **Per-game themes.** Use the ⋯ button in a game to give that table its own felt and card back, or change your usual look for all games.
- **Stats.** Win–loss record, win rate, average score, best round, books made and perfect grabs, plus a running-score chart on the final screen.
- **Turn alerts (optional).** Push notifications when it's your turn, when a round starts, and when a round ends. These need the Blaze plan (see setup step 5).

## House rules (built in)

- 11-card hand and 11-card foot each. Every game uses four decks of cards, jokers in.
- Four rounds. You need 50, 90, 120, then 150 points to go down.
- On your turn, draw 2 from the stock, or pick up the top 7 cards of the pile with two natural cards that match the top card. You can't pick up a wild or a 3.
- Melds start with at least 3 cards of one rank, and must have more natural cards than wilds. Wilds are 2s and jokers, and a meld can hold any number of them as long as it has more naturals. A meld becomes a book at 7 cards.
- 3s can't be melded. Black 3s count −10 and red 3s −300 if they're left in your hand or foot.
- To go out your team needs a book of 7s (clean or dirty), plus 2 clean books and 2 dirty books. 7s books never count as one of the clean or dirty books.
- To go out you must be in your foot and play every card (meld them, or discard your last one). Until your team has its books, you must keep at least 2 cards in your foot.
- Clean book 500, dirty book 300, going out +100, perfect grab +100. Card values: joker 50, ace and 2 20, 8 to king 10, 4 to 7 5. Cards left in hand or foot count against you.

You can change the numbers at the top of `js/engine.js` (for example `SPIN_BONUS`, `MINS`, `SPIN_VALUES`).

---

## Why GitHub Pages plus Firebase

GitHub Pages is a good home for the app, but it can only serve static files. It can't store games or send notifications. So the app is split in two:

| Piece | Where it runs | Cost |
| --- | --- | --- |
| The app itself (HTML/CSS/JS, icons, service worker) | **GitHub Pages** | Free |
| Player sign-in, live game sync across phones | **Firebase Auth + Firestore** | Free (Spark plan) |
| "Your turn" push notifications | **Firebase Cloud Functions + Cloud Messaging** | Needs the **Blaze** (pay-as-you-go) plan. A family game stays well inside the free allowance, so it should cost $0. Set a budget alert to be safe. |

If you'd rather not switch to Blaze, skip step 5 below. Everything else works, including in-app "Your turn" toasts, vibration and the home-screen badge while the app is open. You just won't get notifications while the app is closed.

## Try it right away (demo mode)

Until you paste in a Firebase config, the app runs in **demo mode**. Games are saved in that browser only, with sample players Alex, Blair, Casey and Drew (PIN `1234`). A "Play as …" button lets you take every seat on one device. It's a quick way to see the whole flow.

```bash
cd HandAndFoot
python3 -m http.server 8080    # then open http://localhost:8080
npm test                        # runs the rules engine tests (Node 20+)
```

## Setup

### 1. Put it on GitHub Pages

```bash
git init -b main && git add . && git commit -m "Hand & Foot PWA"
gh repo create HandAndFoot --public --source=. --push
```

Then on GitHub, go to **Settings → Pages → Build and deployment**, choose **Deploy from a branch**, then **main** and **/ (root)**, and save. After a minute your site is live at `https://<your-username>.github.io/HandAndFoot/`, in demo mode.

### 2. Create a Firebase project

1. Go to <https://console.firebase.google.com> and choose **Add project** (Google Analytics is optional).
2. Under **Project settings → General → Your apps**, add a **Web app**. Copy the `firebaseConfig` values into `js/config.js`.
3. Under **Build → Authentication → Get started**, enable **Email/Password**. Players never type an email: the app derives one from each player's name, and the PIN is their password. Then under **Settings → Authorized domains**, add `<your-username>.github.io`.
4. Under **Build → Firestore Database → Create database**, start in **production mode** and pick a location near you.

### 3. Deploy the security rules

```bash
npm install -g firebase-tools
firebase login
firebase use --add            # pick your project
firebase deploy --only firestore:rules
```

### 4. Turn on web push

Under **Project settings → Cloud Messaging → Web configuration → Web Push certificates**, click **Generate key pair**. Paste the key into `vapidKey` in `js/config.js`.

### 5. Deploy the notification function (optional, Blaze plan)

Notifications are off by default (`pushEnabled = false` in `js/config.js`). To turn them on, upgrade the project to Blaze, deploy the function, then set `pushEnabled = true` and push.

```bash
cd functions && npm install && cd ..
firebase deploy --only functions
```

When it asks for `APP_URL`, enter your Pages address with the trailing slash, for example `https://yourname.github.io/HandAndFoot/`.

### 6. Push the config and play

```bash
git add js/config.js && git commit -m "Connect Firebase" && git push
```

The Firebase web config is safe to publish. It identifies your project, and the security rules in `firestore.rules` decide who can read what.

## Installing on phones

- **iPhone (iOS 16.4 or later):** open the site in **Safari**, tap **Share → Add to Home Screen**, then open Hand & Foot from the home screen and use **Menu → Turn on turn alerts**. iOS only allows web notifications for apps added to the Home Screen.
- **Android (Chrome):** tap **Install** on the banner, or **⋮ → Install app**, then turn on alerts.

## How it's built

```
index.html               app shell
css/app.css              all styles (mobile first, safe-area aware)
js/engine.js             the rules: dealing, melds, books, going down/out, scoring (pure functions)
js/app.js                screens and interactions
js/wheel.js              the spin wheel
js/backend-firebase.js   Firestore sync, PIN sign-in, push registration
js/backend-demo.js       local demo backend (same interface)
js/backend-practice.js   practice games vs the computer (on-device)
js/bot.js                the computer opponent (plans each turn through the rules engine)
js/sound.js              synthesized sound effects
fonts/                   Bodoni Moda display face (SIL Open Font License)
js/config.js             your Firebase config + VAPID key
sw.js                    offline cache + notification display
functions/index.js       Cloud Function that sends turn notifications
firestore.rules          who can read/write what
tests/engine.test.mjs    rules tests, including a fuzz test of full games
tests/bot.test.mjs       computer-vs-computer full games (2 and 4 players)
```

Each move runs through the same rules engine inside a Firestore transaction. Two players tapping at the same moment can't corrupt a game.

### A note on trust

Your hand and foot can only be read by you. The draw pile is stored where every seated player's app can read it, so someone who opens the browser's developer tools could peek at the stock. That's fine for a friends-and-family game. If you ever want it cheat-proof, the next step is to move the moves into Cloud Functions, so only the server touches the deck.

### Updating

When you change files, bump `VERSION` in `sw.js` (for example `hf-v2`) so installed apps pick up the new version on their next launch.

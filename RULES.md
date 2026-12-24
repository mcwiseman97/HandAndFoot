# Hand & Foot: Rules and Game Logic

This is the complete set of rules built into the app, and how the app enforces them. The rules engine lives in `js/engine.js`. Every move goes through it, on every player's phone, before anything is saved, so the app can't drift from what's written here.

---

## 1. Players, teams and turn order

- A game has **2 or 4 players**. Nobody can sit twice.
- **2 players:** each player is their own team.
- **4 players, Partners:** two teams of two. Partners sit across from each other: seats 1 & 3 are one team, seats 2 & 4 the other. Turns alternate between the teams.
- **4 players, Everyone for themselves:** four one-player teams.
- Play goes around the table in seat order.
- The player who starts each round rotates: seat 1 starts round 1, seat 2 starts round 2, and so on.

## 2. The cards

- Every game uses **4 standard decks with jokers**: 4 × 54 = **216 cards**.
- **Wild cards:** all 2s and all jokers.
- **Natural cards:** every other card (A, 4–K), except 3s.
- **3s** are never melded and never wild. They only count against you if they're left over.

### Card values

| Card | Points |
|---|---|
| Joker | 50 |
| Ace, 2 | 20 |
| 8, 9, 10, J, Q, K | 10 |
| 4, 5, 6, 7 | 5 |
| Black 3 | 0 in play; **−10** if left in your hand or foot |
| Red 3 | 0 in play; **−300** if left in your hand or foot |

## 3. Rounds

A game is **4 rounds**. Each round has a minimum you need to **go down** (see §6):

| Round | Points needed to go down |
|---|---|
| 1 | 50 |
| 2 | 90 |
| 3 | 120 |
| 4 | 150 |

## 4. The spin (before each deal)

- Before the cards are dealt, every player spins the wheel. It lands on **18 to 26**: the number of cards you "grabbed".
- Landing on **exactly 22** (a full hand plus a full foot) earns your team a **+100 bonus** for that round.
- The spin never changes the deal. Everyone always gets exactly 11 + 11 cards.
- When the last player spins, the cards are dealt automatically.

## 5. The deal

- The 216 cards are shuffled.
- Each player gets a **hand of 11 cards** and a separate **foot of 11 cards**, kept face down.
- One card is turned up to start the **discard pile**.
- The rest form the **draw pile** (stock): 171 cards in a 2-player game, 127 in a 4-player game.
- Every team starts the round with no melds and not "down".

## 6. Melds, books and going down

### Melds
A **meld** is a set of cards of one rank.

- A **new meld** needs **at least 3 cards**.
- All natural cards in a meld must be the **same rank**.
- A meld needs **at least one natural card**. A meld of only wilds isn't allowed.
- **More naturals than wilds, always.** There's no fixed cap on wilds: 5 naturals + 4 wilds is fine, but 4 + 4 isn't. This applies every time a card is added, too.
- **3s can never be melded.**
- Melds belong to the **team**. Partners build on each other's melds.

### Books
- A meld with **7 or more cards** is a **book**. Books can keep growing past 7.
- **Clean book:** no wild cards.
- **Dirty book:** at least one wild card.
- **Wilds can't be added to a clean book**, since that would make it dirty. Naturals can always be added.

### More than one meld of the same rank
- A team may have **two melds of the same rank**.
- If your team already has an unfinished meld of a rank and you start another one, the app asks first: **"Add to the meld"** or **"Start a separate meld"**.
- Once a meld is a book, a new meld of that rank starts without asking.

### Going down
- Until your team is **down**, the first melds you lay in a round must add up to at least that round's minimum (§3). Points are the card values in the melds.
- Melds you lay before reaching the minimum are **staged**: they're on the table but not committed. Tap a staged meld to take it back into your hand.
- As soon as the staged melds reach the minimum, they **lock in** and your team is down. From then on, anyone on the team can meld freely.
- You **can't discard while you have staged melds below the minimum**. Either add enough to go down, or take them back first.
- You can't play your last card into staged melds that are still under the minimum. You need a card left to discard.

## 7. Your turn

Every turn is: **draw** (or pick up the pile) → **play** (meld, optional) → **discard**.

### Draw
- Draw **2 cards** from the draw pile.
- If only 1 card is left, you draw 1.
- If the draw pile is **empty** when you go to draw, the **round ends immediately** and nobody goes out (§10).

### Or pick up the discard pile
Instead of drawing, you can take the discard pile:

- You need **two natural cards matching the top card** in your hand.
- The pile **can't be picked up** when its top card is a **wild** or a **3**.
- You take the **top 7 cards**, or the whole pile if it has fewer than 7.
- The **top card plus your two naturals** form a meld. If your team already has an unfinished meld of that rank, you choose whether they go on it or start a new one.
- The **other cards** (up to 6) go into your hand.
- **If your team isn't down yet,** the pickup meld counts toward the round minimum and must go down this turn. If you can't make the minimum, choose **Put pile back** to undo the pickup and draw instead.

In the app, tap the discard pile and it finds your two matching cards. It shows the cards you'd take and asks you to confirm.

### Play
- Lay new melds and add to your team's melds, following §6.

### Discard
- End your turn by putting **one card** on the discard pile. Play passes to the next seat.

## 8. Your foot

- When your **hand runs out**, you pick up your **foot** and play from it.
  - Run out by **melding:** pick up the foot and keep playing this turn.
  - Run out by **discarding:** pick up the foot, and your turn ends.
- **The 2-card rule:** once you're in your foot, until your team meets the going-out requirements (§9), you **must keep at least 2 cards** (one to discard, one to hold). You can't meld down to a single card.

## 9. Going out

To go out, your **team** must have:

1. **A book of 7s** (clean or dirty), and
2. **2 clean books**, and
3. **2 dirty books**.

**A 7s book never counts as one of the clean or dirty books**, however many 7s books you have.

You go out by **playing every card while in your foot**, whether the last card goes into a meld or is your discard. Going out ends the round, and your team gets **+100**.

## 10. End of a round

A round ends when:

- **someone goes out**, or
- **a player goes to draw and the draw pile is empty.** In that case nobody gets the going-out bonus.

## 11. Scoring

At the end of each round, every team scores:

| Item | Points |
|---|---|
| Each **clean book** (7s books included) | +500 |
| Each **dirty book** (7s books included) | +300 |
| **Every card in your melds and books** | + its card value (§2) |
| **Going out** | +100 |
| Each player who spun **exactly 22** | +100 |
| **Cards left** in each player's hand **and** unplayed foot | − their value, with black 3 = −10 and red 3 = −300 |

- The round total is added to the team's running score.
- The round breakdown and running totals are shown after every round.

## 12. End of the game

- After **round 4**, the team with the **highest total wins**.
- If two or more teams tie for the highest total, they're **co-winners**.
- The end screen shows each round's breakdown and the final totals, with options for a rematch.
- Any player can **end a game early** from the game menu. It's then removed from everyone's list and doesn't count toward anyone's record or head-to-head history.

---

# How the app runs the game

## Game states

```
spinning ──(everyone spins)──▶ playing ──(someone goes out / draw pile empty)──▶ roundEnd
    ▲                                                                              │
    └───────────────────────(next round, rounds 1–3)────────────────────────────────┘
                                                     after round 4 ──▶ over
any time:  End game ──▶ ended
```

During `playing`, each turn has two phases:

- **`draw`**: the player may draw or pick up the pile.
- **`play`**: the player may meld, take back staged melds, put the pile back, and must end with a discard.

## Actions and what each one checks

| Action | Allowed when | Checks |
|---|---|---|
| **spin** | Round is spinning; you haven't spun | Value must be 18–26. Last spin deals the cards. |
| **draw** | Your turn, draw phase | Empty draw pile ends the round. |
| **pickup** | Your turn, draw phase | Pile not empty; top not wild or 3; exactly two naturals of the top rank from your hand; an optional target must be your team's unfinished meld of that rank. |
| **cancelPickup** | Your turn, after a pickup that hasn't gone down | Returns the pile, your naturals and any staged melds; back to the draw phase. |
| **meld** (new) | Your turn, play phase | §6 meld rules. Goes to staged melds if your team isn't down. |
| **meld** (add to one) | Your turn, play phase | Only that rank or wilds; wilds can't go on a clean book; more naturals than wilds afterwards. |
| **unstage** | Your turn, play phase | Takes a staged meld back into your hand (not the pickup meld). |
| **discard** | Your turn, play phase | No staged melds below the minimum. Then the foot or going-out check, then the next turn. |
| **nextRound** | Round over, rounds 1–3 | Clears melds and spins and starts the next spin. |
| **endGame** | Game not finished | Marks the game ended for everyone. |

After every meld, pickup or discard, the app checks your hand:

- **Empty, not in your foot:** pick up the foot (§8).
- **Empty, in your foot:** go out if the team qualifies (§9); otherwise the move is refused.
- **One card left, in your foot, team not qualified, and the move wasn't a discard:** refused (the 2-card rule).

Any refused move is undone completely, and the app shows a message saying why.

## How moves are saved

- **Every move is checked twice.** Your phone checks it before sending, and it's checked again inside a single database transaction against the latest saved game. So two players can't make conflicting moves at the same time.
- **Each player's hand and foot are private.** The security rules only let that player read them.
- **The draw pile order** is stored separately from the visible game, so players can't see what's coming.
- **Running penalty totals** (the points left in each player's hand and foot) are updated with each move, so the round can be scored the moment it ends.
- **The visible game** holds the melds, discard pile, card counts, turn, phase, log and scores, and updates live for everyone.

## Notifications

- After each move, the player's app tells a small notification service (a Cloudflare Worker) which game changed.
- The service also checks every minute for games that changed, as a backup. That covers players whose app is out of date.
- It works out who needs to know:
  - **"Your turn"** goes to the player whose turn it now is.
  - **A spin reminder** goes to everyone who hasn't spun.
  - **A round-over or game-over message** goes to everyone.
- Each moment is announced only once.
- Nobody is notified about their own move, or while they have the app open on screen.

## Practice games and Rook

- Practice games run against **Rook**, the computer player, and follow exactly the same rules.
- They're saved on the phone, and also to the player's account so they follow them between devices.
- **How Rook plays:**
  - Picks up the pile only when it can then get its team down this turn.
  - Melds as much as it legally can, aiming for books and the 7s book, and adds to an existing meld of the same rank rather than starting a second one.
  - Discards red 3s first, then black 3s, then its least useful cards. It avoids discarding wilds and ranks the other side is collecting.

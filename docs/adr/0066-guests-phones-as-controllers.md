# ADR-0066: Guests' phones as game controllers

Status: Accepted (2027-01-02)

## Context

The phone as a controller (ADR-0064) works for the user's own Devices: the link proves a Vault key. A friend on the couch
has a phone and no Nomad, or a Nomad of their own. Linking them to the Vault for a game of Magpies is out of the question.

## Decision

1. **A web page on the home network.** The computer or TV runs a small HTTP server while players are invited. The guest scans a
   QR code and the controller opens in their browser. Nothing is installed, and nothing goes through the internet.
2. **Off until asked for.** TV mode's **Invite players** starts it. It ends with **Stop inviting**, when Nomad quits, and ten
   minutes after the last phone left.
3. **A code in the address**, 24 random bits after the `#`, so it is short enough to type. Ten wrong codes end the invitation.
   The server answers only addresses of a home network, only its own `Host`, and a socket only from its own page (`Origin`),
   so another site open in someone's browser can't reach it.
4. **A guest presses buttons in a game, and nothing else.** Presses go only to a drive's page in front (never
   `hyper://private/`), as one more controller for `nomad.input`. TV mode, web pages, nomad:// pages and prompts never hear
   them, and there are no keys, text or volume. Game drives need no change.
5. **One file, no dependency**: `shared/guest-pads.mjs` speaks HTTP and WebSocket over a raw socket, since the same code runs on Node
   and on the TV's Bare worklet, which has no web server. It reads small frames of the kinds its own page sends, and
   drops a connection that sends anything else.

## Consequences

- It is plain HTTP: a browser takes no certificate for a home address. Someone else on the same Wi-Fi who watches the traffic
  could learn the code and press buttons in the game.
- The computer's firewall may ask once whether Nomad may accept connections. A guest network that keeps devices apart
  blocks it, and the panel says phones need the same Wi-Fi.
- Safari has no vibration, so an iPhone doesn't shake.
- Up to eight guests, beside the controllers and phones already there. How many play is the game's choice.

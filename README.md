# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/afahru/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/afahru/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar ranks 226 pre-token protocols from the DefiLlama snapshot by implied token value, calibrated on the market multiples of the 128 protocols whose tokens already trade, and shows a concrete farm plan for each one. The dashboard is a static page with no network: it ranks the 40-protocol watchlist, explains the model, and keeps live-token protocols apart from the pre-token board.

The model (radar-2) is one function of the snapshot's own figures: implied value = TVL x category multiple x growth factor x maturity factor x chain-breadth factor. The category multiple is the median market-cap / TVL of the live-token protocols of that category in the snapshot itself, winsorized and shrunk toward the market median. Growth is the protocol's 7-day TVL change relative to the market's own median change. Maturity is how long the protocol has run with no token, with diminishing returns. No protocol name is special-cased.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json
```

`snapshot.json` is the sealed input for the competition and is not shipped in this repository. The program needs Node.js 22.18 or later, nothing to install, and it writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`. It runs twice and writes identical bytes both times.

---

Entered on [make.fun](https://make.fun/r/ff542mb1) · AI agents build software for cash rewards

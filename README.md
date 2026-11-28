[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/nagn4g/png-squeeze-01/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/nagn4g/png-squeeze-01/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# PNG Squeeze

One Node.js program (`main.ts`) that rewrites 1280x720 RGBA screenshots as the smallest lossless PNG. It uses optimal-parsing deflate (dynamic-programming LZ77 match selection, Huffman block splitting, and iterative refinement), and tries multiple representations (RGBA, palette, grey) and filters before keeping the best. The encoder is fully deterministic: the same input always yields byte-identical output. On the practice set it scores 761.784 (8/8 instances) in ~37s of the 60s budget.

## Run

```sh
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

`MAKEFUN_INPUT_DIR` holds one directory per instance, each with an `image.png`; `MAKEFUN_OUTPUT_DIR` receives the rewritten `image.png` for each instance.

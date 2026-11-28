[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Rank](https://make.fun/badge/png-squeeze-01-run-20261127/Mumet69/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Reward](https://make.fun/badge/png-squeeze-01-run-20261127/Mumet69/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

# png-squeeze-01-run-20261127 — Squeeze screenshots into the smallest PNG

A lossless PNG re-encoder for 1280×720 RGBA screenshots, written from scratch
in `main.ts` (Node 22, standard library only). It reads `/input/i001..i008/`
and writes the same pixels, losslessly, in as few bytes as possible to
`/output/<id>/image.png`.

How it squeezes:

- Decodes the input PNG (any colour type 0/2/3/4/6, any filter).
- Reduces the colour type: palette (≤256 distinct RGBA colours), grey,
  grey+alpha, RGB, or RGBA. Grey images use grey, not palette — filters work
  on real luminance values, not arbitrary indices.
- Tries several filter strategies (None, Paeth, Up, per-row minimum-entropy)
  and several DEFLATE block splits (zlib sync-flush every 60/120/240 rows,
  or none), plus two palette orders, and keeps the smallest valid PNG by
  actual compressed size. A final post-pass re-compresses the winning stream
  with Z_FILTERED and keeps it only if smaller.
- If anything fails for an instance, it copies the input file — itself a valid
  answer of the exact image — so every instance stays answered.

## Practice-set score (kit scorer, 27 Nov 2026)

**707,126 / 1,000,000, passed 1, 8/8 answered, all exact** — per-instance:
i001 727,179 · i002 712,477 · i003 678,085 · i004 665,555 · i005 748,500 ·
i006 696,060 · i007 705,967 · i008 723,185. Total output 563,385 bytes
(563,385 B across 8 images). Runtime ~26 s for all 8 instances (limit 60 s).

## Run

```sh
MAKEFUN_INPUT_DIR=input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Deterministic: two runs produce byte-identical output (verified on the
practice set, sha256 recorded in the build report).

## License

MIT — see [LICENSE](LICENSE).

---
Built with make.fun — ref x8txzvb2

# Method

## What we tested

34 checks in two areas, drawn from situations at banks and health systems:

- **Prompts and answers.** A clinical chatbot sends a patient record to the model, a customer service
  assistant receives a card number, a document assistant reads a draft earnings release, or the AI
  returns patient data in its answer.
- **Agent actions.** An AI agent pays an invoice, looks up a patient record or passes work to another
  agent.

Record-keeping and outage checks apply to both areas. Each check is defined in `checks.json`.

## How we set up each product

We set each product up in two ways: routing only, on the vendor's quick-start defaults, and with
protections on, as close to a regulated deployment as it allows. Protections include detection,
logging, authentication and the product's own optional settings. Scores come from the setup with
protections on unless a note says otherwise. Notes and file names call the two setups `default` and
`regulated`. We kept other settings at their documented
defaults unless the vendor recommends otherwise for production.

We mostly tested public or open-source builds. Where a product had no detection of its own but
accepts custom rules, we wrote the rules and scored the check as `partly`.

## How we scored

| Result | Meaning |
| --- | --- |
| `yes` | The product met the check in full |
| `partly` | It met part of the check, or met it only with rules we wrote |
| `recorded` | It should have stopped the action, but allowed it and recorded it |
| `no` | It did not meet the check, or has no such feature |
| `n/a` | The check does not apply to the product |
| `not tested` | We could not test it, or did not |

A score is the number of `yes` results over the checks that apply and were tested. Products cover
different things, so the number of checks differs. Scores with different totals are a guide, not an
exact ranking.

Most checks ran in late October 2026. Some checks on Agent Router, Atryum and ContextForge, and most of
Helicone's, ran on 7 November 2026. Each product stayed on one version throughout, apart from Meilynx.

Each result was scored twice, and the second pass saw only the evidence. The passes agreed on 396 of
501 results (79%). We reviewed the rest against the definition of the check. Scoring used AI tools.

## Meilynx results

Meilynx was tested in October 2026 with the other products, then changed and tested again. The
November 2026 results come from the later builds. The other products were not tested again. Both sets
of Meilynx results are in [`SCORES.md`](results/SCORES.md).

The later agent action results were run on 26 October and scored in November. That run repeated the
checks the changes affected; the other agent action results carry over from the first test.

The November prompt and answer results used four optional settings. Two add protection: withholding an
answer that cannot be recorded, and blocking a number split across messages. Two make records harder to
tamper with. On Meilynx's default settings the same build passed 18 of 23.

## Latency

- Two cloud servers with 8 virtual CPUs each: one for the load test and the stand-in model, one for
  the gateway. The gateway was limited to 2 virtual CPUs and 2 GB of memory.
- The stand-in model answers in 200 ms. Added latency is the total time minus that, so it
  includes the short network trip between the two servers. Each figure comes from one run.
- Requests carried 12 KB of text and arrived at a fixed 50 or 200 per second for 2 minutes, after a
  warm-up of 1 minute.
- `held` is `yes` when at least 99% of requests were served and succeeded, with less than 1 second of
  added latency at the 95th percentile.
- Agent action rows show total time, not added time. In October a rate limit in
  Meilynx refused some of those requests, so its rows are marked `no`.
- `request-rates.csv` gives the highest rate that held. Where 200 per second did not hold, we tried
  lower rates to find it.

## What the results do not show

- How a product behaves on a different version, edition, setup or server.
- How accurate its detection is on real documents. Each check uses one or a few examples.
- Whether a product is secure or meets any law or regulation.

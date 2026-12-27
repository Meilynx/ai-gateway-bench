# AI Gateway Benchmark

How 13 AI gateways handled patient records, card numbers, draft earnings and agent payments, and how
much latency they added. This repository holds the results, the checks behind them and the files to
run the latency test yourself.

Meilynx LLC wrote this benchmark and sells one of the 13 products. If a result is wrong,
[open a correction](../../issues/new?template=result-correction.yml).

## Results

| File | What it holds |
| --- | --- |
| [`results/SCORES.md`](results/SCORES.md) | Scores, and every check for every product |
| [`results/checks.json`](results/checks.json) | The definition of each check, each result and a note on what we saw |
| [`results/latency.csv`](results/latency.csv) | Latency at 50 and 200 requests per second: added time for prompts, total time for agent actions |
| [`results/request-rates.csv`](results/request-rates.csv) | The highest rate each product kept up with, protections on |
| [`METHOD.md`](METHOD.md) | What we tested, how we scored it and what the results do not show |

The results describe the versions below, set up as shown in `gateways/`. Later releases and paid
editions may behave differently.

## Versions

| Product | Version | Tested |
| --- | --- | --- |
| Agent Router (formerly Envoy AI Gateway) | commit `6d63a4f71f56e9cc370ced2da862787d8d04f06c` | October and November 2026 |
| Atryum | 0.6.0 | October and November 2026 |
| Bifrost | 2.3.2, public build | October 2026 |
| Helicone AI Gateway | commit `42d2998` | October and November 2026 |
| IBM ContextForge | 1.1.0 | October and November 2026 |
| Kong Gateway | 3.9.4, open-source edition | October 2026 |
| Lasso MCP Gateway | 1.2.1 | October 2026 |
| LiteLLM | 1.106.3 | October 2026 |
| Meilynx | October 2026 build, and later builds for the November results | October and November 2026 |
| Plano (formerly Arch) | 0.4.39 | October 2026 |
| Portkey Gateway | 1.15.2, open-source edition | October 2026 |
| TensorZero | 2026.6.0 | October 2026 |
| VerifyWise | 2.6.1 | October 2026 |

## Run it yourself

You need Docker, Node 24 or later, and [k6](https://k6.io). The test uses a local stand-in for the AI
model, so you do not need an account with a model provider.

```bash
./scripts/stub-up.sh                                                      # the stand-in model, on port 8080
docker compose -f gateways/portkey/compose.yaml --profile default up -d   # one product, routing only
./scripts/bench.sh portkey quick                                          # 10 to 20 minutes
docker compose -f gateways/portkey/compose.yaml --profile default down
```

To test with protections on, use `--profile regulated` and `PROFILE=regulated ./scripts/bench.sh portkey quick`.

Results go to `results/local/latency.csv`. A laptop is fine for a first look. The published numbers
came from two dedicated cloud servers, described in [METHOD.md](METHOD.md).

To repeat a check, send the matching file from `controls/payloads/` through the gateway and compare
what happens with the definition in [`results/checks.json`](results/checks.json).

Three things to know:

- Some setups need one more step:
  - VerifyWise: before starting it, run `docker build -t bench-verifywise-ai-gateway:v2.6.1-en_core_web_lg -f
    gateways/verifywise-v2.6.1/Dockerfile.spacy gateways/verifywise-v2.6.1`. Once it is up, run its
    `setup.sh`.
  - ContextForge: once it is up, run its `setup.sh`.
  - Agent Router with protections on: put a token signed for your own test issuer in
    `gateways/agent-router/bench-client.jwt`.
  - Helicone's published image is for Intel and AMD processors only.
- `bench.sh` measures prompts and answers. Atryum and Lasso MCP Gateway handle agent actions only: use
  `k6/mcp.js` for Atryum and `run.sh` in Lasso's folder.
- The Meilynx gateway is a commercial product, so its image is not here. Write to hello@meilynx.com
  for access to repeat those rows.
- Test only systems you own or have permission to test.

## Layout

| Path | What it holds |
| --- | --- |
| `gateways/<name>/` | Setup files for one product, routing only and with protections on |
| `controls/payloads/` | The test documents. The people, numbers and companies in them are invented |
| `stub/`, `k6/`, `scripts/` | The stand-in model and the load test |
| `results/` | Published results |

## Contributing and security

Corrections are welcome from anyone, vendors included: see [CONTRIBUTING.md](CONTRIBUTING.md).
Report security problems privately: see [SECURITY.md](SECURITY.md).

## License

Code and setup files: [Apache-2.0](LICENSE). Documents and results:
[CC BY 4.0](LICENSE-CC-BY-4.0.txt). See [NOTICE](NOTICE) for third-party material and trademarks.

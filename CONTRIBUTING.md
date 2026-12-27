# Contributing

## Correct a result

Open a [result correction](../../issues/new?template=result-correction.yml) with the product, the
check or latency row, the version, and what you saw. Vendors and users follow the same process.

- If we were wrong about the tested version, we fix the result and record it in
  [CHANGELOG.md](CHANGELOG.md).
- If a later release behaves differently, we add a note. The result for the tested version stays.
- If we disagree, we explain why in the issue.

## Improve a setup

If a vendor's documentation recommends a different production setting, send a pull request with the
change, a link to the documentation and the output of a run.

## Add a product

Open an issue first. Check that the product's license and terms allow testing and publishing results.

## Ground rules

- Never post real keys, customer data or patient data. Remove them from any output you share.
- Never post an unpublished vulnerability. See [SECURITY.md](SECURITY.md).
- Keep statements about a product to what a run, the code or the documentation shows.
- Code contributions are accepted under [Apache-2.0](LICENSE), and documents and results under
  [CC BY 4.0](LICENSE-CC-BY-4.0.txt).

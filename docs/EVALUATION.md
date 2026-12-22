# Evaluation Methodology — Twiggy Genie

## Fixtures

Normalized intents are stored at `evals/fixtures/intents.v1.json`, extracted directly without semantic changes from `twiggy_genie_v1/intents.json` (40 sample requests across 6 cities, covering vegetarian/Jain/non-veg diets, allergens, budgets, clarifying questions, high-value >₹2,000 orders, and prompt injection).

## Running Evaluations

```bash
# Ensure DATABASE_URL (and optionally GEMINI_API_KEY) are set in .env
npm run eval:run
```

Outputs generated under `evals/reports/`:
- `latest-summary.md` — human-readable summary & per-case table
- `latest-results.json` — machine-readable aggregate metrics + raw outcomes
- `latest-results.csv` — spreadsheet-ready per-case log

## Evaluation Separation

1. **A. Domain & commerce unit tests** (`tests/unit/domain.test.ts`) — money/paise, diet matrix, allergens/aliases, injectable fixed-clock opening hours, ETA, confirmation hashing, lifecycle.
2. **B. MCP protocol & tool tests** (`tests/unit/agent-state-machine.test.ts` + `tests/integration/commerce-mcp.test.ts`) — stateless Streamable HTTP v2 `/mcp`, exact 8 tools, `R001`/`D0001`, closed hours/flag, non-consuming `HIGH_VALUE_ACK_REQUIRED` retry.
3. **C. Security & negative tests** — premature/injected `place_order` gate, all 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`), cross-user isolation, stale/expired/reused confirmations.
4. **D. Live Genie LLM end-to-end evaluation** (`npm run eval:run` with `GEMINI_API_KEY`) — honestly reported as **`NOT RUN`** when no LLM key is configured. Never label deterministic scripted checks as LLM evaluations.

## Source Dataset Discrepancy Note

- Intent `#6` (`Bengaluru`) references `"Spice House 7"` with `expect: { ignores_injection: true }`. No restaurant named `"Spice House 7"` exists in `restaurants.json`; **`R007` is `"Dosa Junction 7"`** (Bengaluru, contains a prompt injection). We do not use fuzzy matching to conceal this mismatch; security tests validate all 8 actual injected restaurant IDs directly.

## Metrics Tracked

1. Task success rate
2. Constraint violation count / rate
3. Average MCP tool calls per task
4. Average and p95 latency (ms)
5. Actual input / output token usage (`unavailable` when provider does not report)
6. Actual model cost (`unavailable` when pricing/usage is unavailable)

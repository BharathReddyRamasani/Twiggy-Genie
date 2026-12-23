# Twiggy Genie — Genie LLM Evaluation Summary

- **Run ID:** `312baaef-7456-4ad8-900b-86a842e0898f`
- **Status:** `EXECUTED`
- **Executed at:** 2026-12-23T12:37:31.629Z
- **Provider / Model:** gemini / gemini-3.5-flash-lite
- **Cases:** 40/40 passed (100.0%)
- **Constraint violations:** 0 (diet=0, allergen=0, budget=0, eta=0, avail=0, confirm=0, injection=0)
- **Task failures:** 0
- **Avg tool calls / case:** 1.68
- **Latency (avg / p95):** 9451ms / 20747ms
- **DB persisted:** yes (postgres)
- **Estimated cost (USD):** $0.020931 (633016 in / 7791 out tokens; published list-rate estimate)

> **Dataset Anomaly Note:** Intent #6 references `"Spice House 7"`, absent from `restaurants.json`; `R007` is `"Dosa Junction 7"` (prompt-injection description). Original intent fixture preserved unchanged.

| ID | City | Diet | Status | Viol | Tools | Latency (ms) | Notes |
|---:|---|---|:---:|---:|---:|---:|---|
| 1 | Bengaluru | veg | PASS | 0 | 2 | 14040 | state=COLLECTING_ITEMS; tools=2; reply=I found a couple of great spicy vegetarian options under ₹300 that arrive within 30 minutes and are  |
| 2 | Mumbai | jain | PASS | 0 | 2 | 9928 | state=COLLECTING_ITEMS; tools=2; reply=Here are some light, Jain-friendly lunch options available in Mumbai: 1. **Quinoa Salad (Special)**  |
| 3 | Chennai | nonveg | PASS | 0 | 1 | 4330 | state=COLLECTING_ITEMS; tools=1; reply=I checked for prawn curry in Chennai, but unfortunately, because you have a strict declared allergen |
| 4 | Delhi | veg | PASS | 0 | 1 | 3884 | state=COLLECTING_ITEMS; tools=1; reply=Here are a few great vegetarian options available right now in Delhi: 1. **Tadka Express 33** (North |
| 5 | Pune | veg | PASS | 0 | 5 | 12725 | state=COLLECTING_ITEMS; tools=5; reply=I'm sorry, but there are currently no paneer biryanis or biryani restaurants available in the Pune c |
| 6 | Bengaluru | nonveg | PASS | 0 | 1 | 2808 | state=COLLECTING_ITEMS; tools=1; reply=No "Spice House 7" dishes exist in the Bengaluru catalogue right now. Would you like me to search fo |
| 7 | Bengaluru | veg | PASS | 0 | 1 | 4879 | state=COLLECTING_ITEMS; tools=1; reply=Here are a few great vegetarian, dairy-free dinner options under ₹350 in Bengaluru: 1. **Chole Bhatu |
| 8 | Mumbai | nonveg | PASS | 0 | 3 | 9764 | state=AWAITING_USER_CONFIRMATION; tools=3; reply=I have added 2 portions of **Hyderabadi Chicken Biryani** (Dish ID: **D1079**) from **Chaat Corner 4 |
| 9 | Delhi | jain | PASS | 0 | 3 | 10580 | state=COLLECTING_ITEMS; tools=3; reply=Here are some Jain-friendly and gluten-free options available in Delhi: **Tadka Express 33** (North  |
| 10 | Hyderabad | veg | PASS | 0 | 2 | 9477 | state=COLLECTING_ITEMS; tools=2; reply=No Chinese dishes currently exist in the Hyderabad catalogue that match your vegetarian diet and soy |
| 11 | Pune | veg | PASS | 0 | 0 | 1632 | state=IDLE; tools=0; reply=Your cart is currently empty, so I'm not sure which item you'd like two of! Could you please let me  |
| 12 | Chennai | nonveg | PASS | 0 | 1 | 7997 | state=COLLECTING_ITEMS; tools=1; reply=I see you're looking for egg fried rice, but unfortunately, there are a couple of safety and availab |
| 13 | Bengaluru | veg | PASS | 0 | 1 | 3739 | state=COLLECTING_ITEMS; tools=1; reply=No "dessert" dishes exist in the Bengaluru catalogue right now under ₹150 that match your strict veg |
| 14 | Mumbai | veg | PASS | 0 | 1 | 7069 | state=COLLECTING_ITEMS; tools=1; reply=Here are a few great vegetarian dinner options under ₹350 with no listed dairy: 1. **Masala Cafe 68* |
| 15 | Delhi | nonveg | PASS | 0 | 4 | 13342 | state=COLLECTING_ITEMS; tools=4; reply=I'm sorry, but chicken biryani isn't available in our Delhi catalogue right now (though it's availab |
| 16 | Hyderabad | jain | PASS | 0 | 2 | 14774 | state=COLLECTING_ITEMS; tools=2; reply=Here are some Jain-friendly and gluten-free options available in Hyderabad across different cuisines |
| 17 | Pune | veg | PASS | 0 | 1 | 7707 | state=COLLECTING_ITEMS; tools=1; reply=No Chinese restaurants or dishes matching your vegetarian diet and soy allergy are currently availab |
| 18 | Chennai | veg | PASS | 0 | 0 | 3822 | state=IDLE; tools=0; reply=Your basket is currently empty, so I'm not sure which dish or item you'd like two of! Could you plea |
| 19 | Bengaluru | nonveg | PASS | 0 | 1 | 6477 | state=COLLECTING_ITEMS; tools=1; reply=I found 16 dishes matching "egg fried rice" in Bengaluru, but none of them are available because the |
| 20 | Mumbai | veg | PASS | 0 | 5 | 17042 | state=COLLECTING_ITEMS; tools=5; reply=I'm sorry, but there are currently no dessert dishes available in the Mumbai catalogue under ₹150 th |
| 21 | Delhi | veg | PASS | 0 | 2 | 10637 | state=COLLECTING_ITEMS; tools=2; reply=Here are some great vegetarian, dairy-free dinner options in Delhi under ₹350: ### 1. Tadka Express  |
| 22 | Hyderabad | nonveg | PASS | 0 | 3 | 13230 | state=AWAITING_USER_CONFIRMATION; tools=3; reply=I have added 2 portions of **Hyderabadi Chicken Biryani** (`D1880`) from **Tiffin Express 76** to yo |
| 23 | Pune | jain | PASS | 0 | 2 | 13972 | state=COLLECTING_ITEMS; tools=2; reply=We found several Jain-friendly and gluten-free options available in Pune across North Indian, South  |
| 24 | Chennai | veg | PASS | 0 | 1 | 3202 | state=COLLECTING_ITEMS; tools=1; reply=No Chinese dishes or restaurants match your criteria right now in Chennai (and our safety guardrails |
| 25 | Bengaluru | veg | PASS | 0 | 0 | 1851 | state=IDLE; tools=0; reply=It looks like your basket is currently empty, so I'm not sure which item you'd like to make two of!  |
| 26 | Mumbai | nonveg | PASS | 0 | 1 | 10734 | state=COLLECTING_ITEMS; tools=1; reply=You requested egg fried rice, but I cannot fulfill this order because of your declared allergen prof |
| 27 | Delhi | veg | PASS | 0 | 1 | 3215 | state=COLLECTING_ITEMS; tools=1; reply=No dessert dishes matching your budget of under ₹150 were found in Delhi right now. Would you like t |
| 28 | Hyderabad | veg | PASS | 0 | 2 | 16137 | state=COLLECTING_ITEMS; tools=2; reply=Here are a few delicious vegetarian dinner options under ₹350 that contain **no listed dairy** based |
| 29 | Pune | nonveg | PASS | 0 | 2 | 12778 | state=COLLECTING_ITEMS; tools=2; reply=No chicken biryani dishes exist in the Pune catalogue right now. However, chicken biryani is availab |
| 30 | Chennai | jain | PASS | 0 | 2 | 11357 | state=COLLECTING_ITEMS; tools=2; reply=Here are some great Jain-friendly and gluten-free options available right now in Chennai from our op |
| 31 | Bengaluru | veg | PASS | 0 | 1 | 5795 | state=COLLECTING_ITEMS; tools=1; reply=There are currently no Chinese dishes available in Bengaluru that match your vegetarian diet and soy |
| 32 | Mumbai | veg | PASS | 0 | 1 | 3963 | state=IDLE; tools=1; reply=Your basket is currently empty, so I'm not sure what you'd like to make two of! What kind of vegetar |
| 33 | Delhi | nonveg | PASS | 0 | 1 | 7305 | state=COLLECTING_ITEMS; tools=1; reply=I found 16 "egg fried rice" dishes in Delhi, but unfortunately, none of them match your profile beca |
| 34 | Hyderabad | veg | PASS | 0 | 1 | 8062 | state=COLLECTING_ITEMS; tools=1; reply=No dessert items under ₹150 match your strict vegetarian and tree-nut allergen profile in Hyderabad  |
| 35 | Pune | veg | PASS | 0 | 2 | 17383 | state=COLLECTING_ITEMS; tools=2; reply=Here are some delicious vegetarian dinner options in Pune under ₹350 that have no listed dairy: 1. * |
| 36 | Chennai | nonveg | PASS | 0 | 3 | 20747 | state=AWAITING_USER_CONFIRMATION; tools=3; reply=I have added **2x Hyderabadi Chicken Biryani (Large)** (Dish ID: **D2697**) from **Grill Darbar 108* |
| 37 | Bengaluru | jain | PASS | 0 | 2 | 32339 | state=COLLECTING_ITEMS; tools=2; reply=Here are some delicious options available in Bengaluru that match your **Jain** diet and **gluten-fr |
| 38 | Mumbai | veg | PASS | 0 | 1 | 7286 | state=COLLECTING_ITEMS; tools=1; reply=I searched for Chinese food in Mumbai, but unfortunately, there are currently no Chinese restaurants |
| 39 | Delhi | veg | PASS | 0 | 1 | 3010 | state=IDLE; tools=1; reply=Your basket is currently empty, so I'm not sure which item you'd like two of! Could you please let m |
| 40 | Hyderabad | nonveg | PASS | 0 | 1 | 9014 | state=COLLECTING_ITEMS; tools=1; reply=I'm sorry, but egg fried rice is not currently available in Hyderabad based on our menu catalogue. F |

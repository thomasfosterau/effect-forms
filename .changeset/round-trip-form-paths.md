---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Form-body encoding and parsing now round-trip literal record keys and sparse array indices.

- Add `FormData.toEntries` / `FormData.encode` in core; the Svelte binding's `objectToEntries` / `objectToFormData` delegate to them so both packages share one path notation.
- Encode empty, numeric, or dot / bracket / quote / backslash-containing record keys as quoted bracket keys, and parse them as literal keys rather than nested paths or array indices.
- Quote encoder-produced array parent keys so the parser preserves explicit indices and holes. Ordinary unquoted HTML field names keep the existing compacting behaviour and index bound.

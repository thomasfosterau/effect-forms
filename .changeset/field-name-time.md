---
"@thomasfosterau/effect-forms": patch
---

Splitting a posted field name takes time in proportion to its length. It took time in proportion to the square of it, so one long name could block the server for seconds. A name nested more than 128 deep is now dropped; a few thousand levels used to overflow the stack. A quoted key after a character outside the Basic Multilingual Plane, such as an emoji, is now read as quoted.

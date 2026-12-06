---
ask: review
---
# XSS probe for dynamic endings

:::question
Ship <img src=x onerror=window.__docEndingsXss=1> now?

- [ ] <script>window.__docEndingsXss=2</script> Yes
- [ ] No

Intent: <script>window.__docEndingsXss=3</script>
:::

TEXT-AFTER-ENDINGS-PROBE

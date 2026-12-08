# Blocks showcase (e2e fixture)

A short document exercising all 3 phase-1 showcase blocks, used by e2e/run.mjs's
`blocks-showcase` feature. Keep this in sync by hand with any syntax change to
:::scrolly/:::stat/:::before-after -- there is no other test that reads this file's shape.

:::scrolly
![Lead diagram](data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2010%2010%27%3E%3Crect%20width%3D%2710%27%20height%3D%2710%27%20fill%3D%27%23888%27%2F%3E%3C%2Fsvg%3E)

### Step one
First step prose.

### Step two
![Step two diagram](data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2010%2010%27%3E%3Crect%20width%3D%2710%27%20height%3D%2710%27%20fill%3D%27%23c33%27%2F%3E%3C%2Fsvg%3E)
Second step prose, with its own diagram.

### Step three
Third step prose, no diagram of its own -- the previous one should keep showing.
:::

:::stat
76s | end-to-end benchmark | delta: from 336s {up}
2,400 | lines of code
:::

:::before-after
### Before
```python
old_version()
```
### After
```python
new_version()
```
:::

## Malformed blocks (must degrade to plain readable text, never blank)

:::scrolly
Only one section, no ### heading at all -- not enough steps.
:::

:::stat

:::

:::before-after
### Only one section
Not a valid comparison.
:::

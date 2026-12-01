# engine/managed

The managed layer every artifact kind builds on: the create lane, the managed bindings and the published-layer readers.
Tier 4: below every feature kind (`engine/features/<kind>/`) and above the record families and gates, so a kind may
require it and it never requires a kind.

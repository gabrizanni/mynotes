# Integrations

```sh
mynotes integrate codex --destination PROJECT   # a Codex skill in that project
mynotes integrate agy --destination PROJECT     # an Antigravity plugin: manifest, skill, agent
```

Both are generic: they contain no private path, course name, credential or note. The command writes
the files; whether the agent loads them has to be checked in the agent.

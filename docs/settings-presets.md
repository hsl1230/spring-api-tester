# Settings Presets

Use these presets as starting points for different teams and workflows.

## Cautious Mode (recommended for teams)

Best for shared environments where accidental replace operations should be guarded.

```jsonc
{
  "springApiTester.confirmBeforeGenerateCollection": true,
  "springApiTester.largeCollectionReplaceWarningThreshold": 100,
  "springApiTester.enableGenerationTelemetryLogs": true
}
```

## Fast Mode (power users)

Best for rapid local iteration where fewer prompts are preferred.

```jsonc
{
  "springApiTester.confirmBeforeGenerateCollection": false,
  "springApiTester.largeCollectionReplaceWarningThreshold": 500,
  "springApiTester.enableGenerationTelemetryLogs": false
}
```

## Monorepo Mode

Best for workspaces with multiple Spring Boot services spread across directories.

```jsonc
{
  "springApiTester.additionalPaths": [
    "/workspace/service-a",
    "/workspace/service-b",
    "/workspace/service-c"
  ],
  "springApiTester.confirmBeforeGenerateCollection": true,
  "springApiTester.largeCollectionReplaceWarningThreshold": 200,
  "springApiTester.enableGenerationTelemetryLogs": true
}
```

## Quick Comparison

| Preset | Confirmation | Replace Warning | Telemetry Logs | Best For |
|---|---|---|---|---|
| Cautious | `true` | `100` | `true` | Team environments and safer collection updates |
| Fast | `false` | `500` | `false` | Solo workflows and rapid iteration |
| Monorepo | `true` | `200` | `true` | Multiple Spring services in one workspace |

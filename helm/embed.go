package helmassets

import "embed"

// ConsoleChart embeds the helm/console chart so the modelsphere CLI can bootstrap
// Console and its built-in ChartMuseum without requiring a local git checkout.
//
//go:embed all:console
var ConsoleChart embed.FS

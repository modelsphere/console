package pluginpackage

import (
	"archive/tar"
	"compress/gzip"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"gopkg.in/yaml.v3"
	"helm.sh/helm/v3/pkg/ignore"
	sigyaml "sigs.k8s.io/yaml"
)

const (
	maxFileBytes    = int64(64 << 20)
	maxTotalBytes   = int64(256 << 20)
	maxPackageBytes = int64(256 << 20)
	maxFiles        = 4096
	// FrontendSizeWarningBytes warns when inline Chart frontend/ assets grow large
	// enough to risk hitting Kubernetes Helm release Secret size limits.
	FrontendSizeWarningBytes = int64(512 << 10)
)

// ChartMetadata is the subset of Chart.yaml needed by the plugin lifecycle.
type ChartMetadata struct {
	APIVersion string `yaml:"apiVersion"`
	Name       string `yaml:"name"`
	Version    string `yaml:"version"`
	Type       string `yaml:"type"`
}

// Artifact is an inspected directory or package that can be handed to Helm.
type Artifact struct {
	Input         string
	Directory     bool
	Chart         ChartMetadata
	Manifest      Manifest
	FrontendBytes int64
}

// Inspect reads only the package metadata and enforces bounded, regular files.
func Inspect(input string) (Artifact, error) {
	stat, err := os.Lstat(input)
	if err != nil {
		return Artifact{}, fmt.Errorf("inspect plugin %s: %w", input, err)
	}
	if stat.Mode()&os.ModeSymlink != 0 {
		return Artifact{}, fmt.Errorf("plugin input cannot be a symbolic link: %s", input)
	}
	if stat.IsDir() {
		return inspectDirectory(input)
	}
	if !stat.Mode().IsRegular() {
		return Artifact{}, fmt.Errorf("plugin input must be a directory or regular .tgz file")
	}
	return inspectArchive(input, stat.Size())
}

// pluginContents holds the metadata documents and every regular file name, so
// the declared frontend entry can be checked against what the artifact ships.
type pluginContents struct {
	metadata      map[string][]byte
	names         map[string]struct{}
	frontendBytes int64
}

func inspectDirectory(input string) (Artifact, error) {
	contents, err := boundedDirectory(input)
	if err != nil {
		return Artifact{}, err
	}
	chartData, ok := contents.metadata["Chart.yaml"]
	if !ok {
		return Artifact{}, fmt.Errorf("Chart.yaml is missing from %s", input)
	}
	manifestData, ok := contents.metadata["plugin.yaml"]
	if !ok {
		return Artifact{}, fmt.Errorf("plugin.yaml is missing from %s", input)
	}
	artifact, err := parseMetadata(input, true, chartData, manifestData, contents.names, contents.frontendBytes)
	if err != nil {
		return Artifact{}, err
	}
	return artifact, nil
}

func inspectArchive(input string, packageSize int64) (Artifact, error) {
	if packageSize > maxPackageBytes {
		return Artifact{}, fmt.Errorf("plugin package exceeds 256 MiB")
	}
	file, err := os.Open(input)
	if err != nil {
		return Artifact{}, fmt.Errorf("open plugin package: %w", err)
	}
	defer file.Close()
	gzipReader, err := gzip.NewReader(file)
	if err != nil {
		return Artifact{}, fmt.Errorf("open plugin package gzip stream: %w", err)
	}
	defer gzipReader.Close()
	reader := tar.NewReader(gzipReader)
	var chartData, manifestData []byte
	names := map[string]struct{}{}
	archiveRoot := ""
	hasArchiveRoot := false
	var total, frontendBytes int64
	for {
		header, nextErr := reader.Next()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			return Artifact{}, fmt.Errorf("read plugin package: %w", nextErr)
		}
		name, err := safeArchiveName(header.Name)
		if err != nil {
			return Artifact{}, err
		}
		if header.Typeflag == tar.TypeDir {
			continue
		}
		relative, root, err := archiveRelativeName(name)
		if err != nil {
			return Artifact{}, err
		}
		if !hasArchiveRoot {
			archiveRoot = root
			hasArchiveRoot = true
		} else if archiveRoot != root {
			return Artifact{}, fmt.Errorf("plugin package contains multiple chart roots")
		}
		if header.Typeflag == tar.TypeSymlink || header.Typeflag == tar.TypeLink {
			return Artifact{}, fmt.Errorf("plugin package contains a link: %s", name)
		}
		if header.Typeflag != tar.TypeReg {
			continue
		}
		if len(names) >= maxFiles {
			return Artifact{}, fmt.Errorf("plugin package contains more than %d files", maxFiles)
		}
		names[relative] = struct{}{}
		if header.Size < 0 || header.Size > maxFileBytes || total > maxTotalBytes-header.Size {
			return Artifact{}, fmt.Errorf("plugin package expansion exceeds limits")
		}
		data, err := readArchiveEntry(reader, header.Size, name)
		if err != nil {
			return Artifact{}, err
		}
		total += header.Size
		if strings.HasPrefix(relative, "frontend/") && relative != "frontend/" {
			frontendBytes += header.Size
		}
		switch relative {
		case "Chart.yaml":
			chartData = data
		case "plugin.yaml":
			manifestData = data
		}
	}
	if chartData == nil || manifestData == nil {
		return Artifact{}, fmt.Errorf("plugin package must contain Chart.yaml and plugin.yaml in one chart root")
	}
	return parseMetadata(input, false, chartData, manifestData, names, frontendBytes)
}

func loadHelmIgnore(root string) (*ignore.Rules, error) {
	rules := ignore.Empty()
	ignorePath := filepath.Join(root, ignore.HelmIgnore)
	stat, err := os.Lstat(ignorePath)
	if err != nil {
		if os.IsNotExist(err) {
			rules.AddDefaults()
			return rules, nil
		}
		return nil, err
	}
	if stat.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("plugin directory contains a symbolic link: %s", ignorePath)
	}
	if !stat.Mode().IsRegular() {
		return nil, fmt.Errorf("plugin directory contains a non-regular file: %s", ignorePath)
	}
	if stat.Size() > maxFileBytes {
		return nil, fmt.Errorf("plugin directory exceeds file or expansion limits")
	}
	file, err := os.Open(ignorePath)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	parsed, err := ignore.Parse(io.LimitReader(file, maxFileBytes))
	if err != nil {
		return nil, fmt.Errorf("parse %s: %w", ignore.HelmIgnore, err)
	}
	parsed.AddDefaults()
	return parsed, nil
}

func boundedDirectory(root string) (pluginContents, error) {
	rules, err := loadHelmIgnore(root)
	if err != nil {
		return pluginContents{}, fmt.Errorf("inspect plugin directory: %w", err)
	}
	contents := pluginContents{metadata: map[string][]byte{}, names: map[string]struct{}{}}
	var total int64
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == root {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		if entry.IsDir() {
			if rules.Ignore(relative, info) {
				return fs.SkipDir
			}
			return nil
		}
		if rules.Ignore(relative, info) {
			return nil
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("plugin directory contains a symbolic link: %s", path)
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("plugin directory contains a non-regular file: %s", path)
		}
		if info.Size() > maxFileBytes || total > maxTotalBytes-info.Size() {
			return fmt.Errorf("plugin directory exceeds file or expansion limits")
		}
		total += info.Size()
		if len(contents.names) >= maxFiles {
			return fmt.Errorf("plugin directory contains more than %d files", maxFiles)
		}
		contents.names[relative] = struct{}{}
		if strings.HasPrefix(relative, "frontend/") && relative != "frontend/" {
			contents.frontendBytes += info.Size()
		}
		if relative == "Chart.yaml" || relative == "plugin.yaml" {
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			contents.metadata[relative] = data
		}
		return nil
	})
	if err != nil {
		return pluginContents{}, fmt.Errorf("inspect plugin directory: %w", err)
	}
	return contents, nil
}

func parseMetadata(input string, directory bool, chartData, manifestData []byte, names map[string]struct{}, frontendBytes int64) (Artifact, error) {
	var chart ChartMetadata
	if err := yaml.Unmarshal(chartData, &chart); err != nil {
		return Artifact{}, fmt.Errorf("parse Chart.yaml: %w", err)
	}
	if !identifierPattern.MatchString(chart.Name) {
		return Artifact{}, fmt.Errorf("Chart.yaml name %q must be lowercase kebab-case", chart.Name)
	}
	if !semverPattern.MatchString(chart.Version) || (chart.Type != "" && chart.Type != "application") {
		return Artifact{}, fmt.Errorf("Chart.yaml must define an application with a SemVer version")
	}
	var manifest Manifest
	if err := yaml.Unmarshal(manifestData, &manifest); err != nil {
		return Artifact{}, fmt.Errorf("parse plugin.yaml: %w", err)
	}
	if manifest.APIVersion == "v1" {
		var meta pluginapi.PluginMeta
		if err := sigyaml.Unmarshal(manifestData, &meta); err != nil {
			return Artifact{}, fmt.Errorf("parse Global plugin.yaml: %w", err)
		}
	}
	if err := manifest.Validate(); err != nil {
		return Artifact{}, fmt.Errorf("validate plugin.yaml: %w", err)
	}
	if manifest.Frontend != nil {
		entry := path.Join("frontend", manifest.Frontend.Entry)
		if _, ok := names[entry]; !ok {
			return Artifact{}, fmt.Errorf("frontend entry %q is missing from the package; build the bundle into the Chart's frontend directory before packaging", entry)
		}
	} else if hasFrontendFiles(names) {
		defaultEntry := path.Join("frontend", DefaultFrontendEntry)
		if _, ok := names[defaultEntry]; !ok {
			return Artifact{}, fmt.Errorf("frontend directory contains assets without default entry %q; build %s or declare frontend.entry in plugin.yaml", defaultEntry, DefaultFrontendEntry)
		}
		manifest.Frontend = &Frontend{
			Type:    "component",
			Runtime: "remote",
			Entry:   DefaultFrontendEntry,
		}
	}
	return Artifact{Input: input, Directory: directory, Chart: chart, Manifest: manifest, FrontendBytes: frontendBytes}, nil
}

func hasFrontendFiles(names map[string]struct{}) bool {
	for name := range names {
		if strings.HasPrefix(name, "frontend/") && name != "frontend/" {
			return true
		}
	}
	return false
}

func readArchiveEntry(reader *tar.Reader, size int64, name string) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(reader, size+1))
	if err != nil {
		return nil, fmt.Errorf("read plugin package entry %s: %w", name, err)
	}
	if int64(len(data)) != size {
		return nil, fmt.Errorf("plugin package entry %s is truncated", name)
	}
	return data, nil
}

func safeArchiveName(raw string) (string, error) {
	if raw == "" || strings.Contains(raw, "\\") || strings.HasPrefix(raw, "/") {
		return "", fmt.Errorf("plugin package contains unsafe path %q", raw)
	}
	for _, part := range strings.Split(raw, "/") {
		if part == ".." {
			return "", fmt.Errorf("plugin package contains unsafe path %q", raw)
		}
	}
	name := path.Clean(raw)
	if name == "." || strings.HasPrefix(name, "../") || name == ".." {
		return "", fmt.Errorf("plugin package contains unsafe path %q", raw)
	}
	return name, nil
}

func archiveRelativeName(name string) (string, string, error) {
	parts := strings.Split(name, "/")
	if len(parts) == 1 {
		return name, "", nil
	}
	root := parts[0]
	relative := strings.TrimPrefix(name, root+"/")
	if root == "" || relative == "" {
		return "", "", fmt.Errorf("plugin package contains an invalid chart root %q", name)
	}
	return relative, root, nil
}

package update

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/mu-xiao-tan/t-one/agent/internal/winhost"
	"golang.org/x/sys/windows"
)

const executableName = "t-one-agent.exe"
const updaterName = "t-one-agent-updater.exe"
const stateFile = "state.json"

var ErrBusy = errors.New("another Agent update or recovery is in progress")

type layout struct {
	root, versions, private string
}

func windowsLayout(root string) (layout, error) {
	if !filepath.IsAbs(root) {
		return layout{}, errors.New("invalid Agent installation root")
	}
	if err := winhost.ValidateDir(root, winhost.ServiceRead); err != nil {
		return layout{}, err
	}
	return layout{root, filepath.Join(root, "versions"), filepath.Join(root, ".update")}, nil
}

func openLayout(root string) (layout, error) {
	l, err := windowsLayout(root)
	if err != nil {
		return l, err
	}
	if err := winhost.ValidateDir(l.versions, winhost.ServiceRead); err != nil {
		return layout{}, err
	}
	return l, winhost.ValidateDir(l.private, winhost.Private)
}

// WithWindowsInstallLock serializes SCM and installation changes with activation.
func WithWindowsInstallLock(root string, action func() error) error {
	l, err := windowsLayout(root)
	if err != nil {
		return err
	}
	if err := winhost.EnsureDir(l.private, winhost.Private); err != nil {
		return err
	}
	lock, err := l.lock()
	if err != nil {
		return err
	}
	defer lock.Close()
	return action()
}

func (l layout) lock() (*os.File, error) {
	path := filepath.Join(l.private, "lock")
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		// 先发布已保护的文件，避免同时初始化的进程打开不完整的 ACL。
		if err := l.publish(path, winhost.Private, true, func(io.Writer) error { return nil }); err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) && !errors.Is(err, windows.ERROR_FILE_EXISTS) {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	file, err := winhost.OpenProtectedRead(path, winhost.Private)
	if err != nil {
		return nil, err
	}
	var overlapped windows.Overlapped
	if err := windows.LockFileEx(windows.Handle(file.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped); err != nil {
		file.Close()
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, ErrBusy
		}
		return nil, err
	}
	return file, nil
}

func (l layout) validateVersion(version string) error {
	if !installedVersion(version) {
		return errors.New("invalid installed Agent version")
	}
	dir := filepath.Join(l.versions, version)
	if err := winhost.ValidateDir(dir, winhost.ServiceRead); err != nil {
		return err
	}
	return winhost.ValidateFile(filepath.Join(dir, executableName), winhost.ServiceRead)
}

// WindowsExecutable resolves an installed executable only after validating its ACL and path.
func WindowsExecutable(root, version string) (string, error) {
	l, err := windowsLayout(root)
	if err != nil {
		return "", err
	}
	if err := winhost.ValidateDir(l.versions, winhost.ServiceRead); err != nil {
		return "", err
	}
	if err := l.validateVersion(version); err != nil {
		return "", err
	}
	return filepath.Join(l.versions, version, executableName), nil
}

// WindowsUpdater resolves the fixed, administrative recovery executable.
func WindowsUpdater(root string) (string, error) {
	if _, err := windowsLayout(root); err != nil {
		return "", err
	}
	path := filepath.Join(root, updaterName)
	return path, winhost.ValidateFile(path, winhost.Private)
}

func (l layout) current() (string, error) {
	version, err := l.currentLink()
	if err != nil {
		return "", err
	}
	return version, l.validateVersion(version)
}

func (l layout) currentLink() (string, error) {
	version, err := readMarker(filepath.Join(l.root, "current"))
	if err != nil {
		return "", err
	}
	if !installedVersion(version) {
		return "", errors.New("invalid Agent current version")
	}
	return version, nil
}

// CurrentWindows returns the selected installed version, including a pending update.
func CurrentWindows(root string) (string, error) {
	l, err := windowsLayout(root)
	if err != nil {
		return "", err
	}
	if err := winhost.ValidateDir(l.versions, winhost.ServiceRead); err != nil {
		return "", err
	}
	return l.current()
}

// WindowsBuild returns the immutable build profile selected at first installation.
func WindowsBuild(root string) (string, error) {
	if _, err := windowsLayout(root); err != nil {
		return "", err
	}
	build, err := readMarker(filepath.Join(root, ".build"))
	if err == nil && build != "standard" && build != "compat" {
		return "", errors.New("invalid installed Agent build profile")
	}
	return build, err
}

func readMarker(path string) (string, error) {
	f, err := winhost.OpenProtectedRead(path, winhost.ServiceRead)
	if err != nil {
		return "", err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 98))
	if err != nil {
		return "", err
	}
	if len(b) < 2 || len(b) > 97 || b[len(b)-1] != '\n' {
		return "", errors.New("invalid Agent installation marker")
	}
	return string(b[:len(b)-1]), nil
}

func (l layout) switchTo(version string) error {
	if err := l.validateVersion(version); err != nil {
		return err
	}
	return l.publish(filepath.Join(l.root, "current"), winhost.ServiceRead, false, func(w io.Writer) error {
		_, err := io.WriteString(w, version+"\n")
		return err
	})
}

func (l layout) cleanup() error {
	entries, err := os.ReadDir(l.private)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".stage-") {
			if err := os.Remove(filepath.Join(l.private, entry.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func (l layout) load() (journal, error) {
	var state journal
	path := filepath.Join(l.private, stateFile)
	file, err := winhost.OpenProtectedRead(path, winhost.Private)
	if errors.Is(err, os.ErrNotExist) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	defer file.Close()
	d := json.NewDecoder(io.LimitReader(file, 8193))
	d.DisallowUnknownFields()
	if err := d.Decode(&state); err != nil || !state.valid() || d.InputOffset() > 8192 {
		return journal{}, errors.New("invalid Agent update journal")
	}
	if _, err := d.Token(); err != io.EOF {
		return journal{}, errors.New("invalid trailing data in Agent update journal")
	}
	return state, nil
}

func (l layout) save(state *journal) error {
	return l.publish(filepath.Join(l.private, stateFile), winhost.Private, false, func(w io.Writer) error {
		return json.NewEncoder(w).Encode(state)
	})
}

func (l layout) publish(dst string, access winhost.Access, exclusive bool, write func(io.Writer) error) error {
	f, err := os.CreateTemp(l.private, ".stage-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = write(f)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := winhost.ProtectFile(f.Name(), access); err != nil {
		return err
	}
	if !exclusive {
		return winhost.ReplaceFile(f.Name(), dst)
	}
	from, err := windows.UTF16PtrFromString(f.Name())
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(dst)
	if err != nil {
		return err
	}
	return windows.MoveFileEx(from, to, windows.MOVEFILE_WRITE_THROUGH)
}

// InstallWindows initializes the version and build selection without changing an existing selection.
// It must be called while holding WithWindowsInstallLock.
func InstallWindows(root, source, version, build string) (string, error) {
	if !installedVersion(version) || (build != "standard" && build != "compat") {
		return "", errors.New("invalid initial Agent version or build")
	}
	l, err := windowsLayout(root)
	if err != nil {
		return "", err
	}
	if err := winhost.EnsureDir(l.versions, winhost.ServiceRead); err != nil {
		return "", err
	}
	pin, err := WindowsBuild(root)
	if errors.Is(err, os.ErrNotExist) {
		if _, err := os.Lstat(filepath.Join(root, "current")); !errors.Is(err, os.ErrNotExist) {
			return "", errors.New("existing Agent selection has no valid build profile")
		}
		err = l.publish(filepath.Join(root, ".build"), winhost.ServiceRead, true, func(w io.Writer) error {
			_, err := io.WriteString(w, build+"\n")
			return err
		})
		pin = build
	}
	if err != nil {
		return "", err
	}
	if pin != build {
		return "", errors.New("当前安装不接受另一种 Windows 构建类型")
	}
	copyBinary := func(w io.Writer) error {
		f, err := winhost.OpenRead(source)
		if err != nil {
			return err
		}
		defer f.Close()
		return copyWindowsExecutable(w, f)
	}
	updater := filepath.Join(root, updaterName)
	if _, err := WindowsUpdater(root); errors.Is(err, os.ErrNotExist) {
		if err := l.publish(updater, winhost.Private, true, copyBinary); err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	}
	if selected, err := l.current(); err == nil || !errors.Is(err, os.ErrNotExist) {
		return selected, err
	}
	if _, err := os.Lstat(filepath.Join(root, "current")); !errors.Is(err, os.ErrNotExist) {
		return "", errors.New("existing Agent selection points to a missing executable")
	}
	dir := filepath.Join(l.versions, version)
	if err := winhost.EnsureDir(dir, winhost.ServiceRead); err != nil {
		return "", err
	}
	dst := filepath.Join(dir, executableName)
	if _, err := os.Lstat(dst); errors.Is(err, os.ErrNotExist) {
		if err := l.publish(dst, winhost.ServiceRead, true, copyBinary); err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	} else if err := sameWindowsExecutable(source, dst); err != nil {
		return "", err
	}
	return version, l.switchTo(version)
}

func copyWindowsExecutable(w io.Writer, f *os.File) error {
	n, err := io.Copy(w, io.LimitReader(f, maxBinaryBytes+1))
	if err == nil && (n < 1 || n > maxBinaryBytes) {
		return errors.New("invalid Agent executable size")
	}
	return err
}

func sameWindowsExecutable(src, dst string) error {
	a, err := winhost.OpenRead(src)
	if err != nil {
		return err
	}
	defer a.Close()
	b, err := winhost.OpenProtectedRead(dst, winhost.ServiceRead)
	if err != nil {
		return err
	}
	defer b.Close()
	var aChunk, bChunk [32 << 10]byte
	for {
		an, aerr := io.ReadFull(a, aChunk[:])
		bn, berr := io.ReadFull(b, bChunk[:])
		if an != bn || aerr != berr || !bytes.Equal(aChunk[:an], bChunk[:bn]) {
			return errors.New("staged Agent version disagrees with the verified executable")
		}
		if aerr == io.EOF || aerr == io.ErrUnexpectedEOF {
			return nil
		}
		if aerr != nil {
			return aerr
		}
	}
}

package update

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

const stateFile = ".update-state.json"

var ErrBusy = errors.New("another Agent update or recovery is in progress")

type layout struct {
	root, versions string
	uid            uint32
}

// The caller passes a fixed path reached through trusted ancestor directories.
func openLayout(root string) (layout, error) {
	if !filepath.IsAbs(root) || filepath.Clean(root) == "/" {
		return layout{}, errors.New("invalid Agent installation root")
	}
	root = filepath.Clean(root)
	l := layout{root: root, versions: filepath.Join(root, "versions"), uid: uint32(os.Geteuid())}
	for _, dir := range [...]string{l.root, l.versions} {
		info, err := os.Lstat(dir)
		if err != nil {
			return layout{}, err
		}
		if !l.owned(info) || !info.IsDir() {
			return layout{}, errors.New("untrusted Agent installation directory")
		}
	}
	return l, nil
}

func (l layout) owned(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == l.uid && info.Mode()&(0022|os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0
}

func (l layout) validateVersion(version string) error {
	if !installedVersion(version) {
		return errors.New("invalid installed Agent version")
	}
	dir := filepath.Join(l.versions, version)
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !l.owned(info) || !info.IsDir() {
		return errors.New("untrusted Agent version directory")
	}
	info, err = os.Lstat(filepath.Join(dir, executableName))
	if err != nil {
		return err
	}
	if !l.owned(info) || !info.Mode().IsRegular() || info.Mode().Perm()&0111 != 0111 {
		return errors.New("untrusted Agent executable")
	}
	return nil
}

func (l layout) current() (string, error) {
	version, err := l.currentLink()
	if err != nil {
		return "", err
	}
	return version, l.validateVersion(version)
}

func (l layout) currentLink() (string, error) {
	link := filepath.Join(l.root, "current")
	info, err := os.Lstat(link)
	if err != nil {
		return "", err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != l.uid || info.Mode()&os.ModeSymlink == 0 {
		return "", errors.New("untrusted Agent current symlink")
	}
	target, err := os.Readlink(link)
	if err != nil {
		return "", err
	}
	version, valid := strings.CutPrefix(target, "versions/")
	if !valid || !installedVersion(version) {
		return "", errors.New("invalid Agent current symlink")
	}
	return version, nil
}

func (l layout) switchTo(version string) error {
	if err := l.validateVersion(version); err != nil {
		return err
	}
	dir, err := os.MkdirTemp(l.root, ".update-stage-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	link := filepath.Join(dir, "current")
	if err := os.Symlink("versions/"+version, link); err != nil {
		return err
	}
	if err := os.Rename(link, filepath.Join(l.root, "current")); err != nil {
		return err
	}
	return syncDirectory(l.root)
}

func (l layout) lock() (*os.File, error) {
	fd, err := syscall.Open(filepath.Join(l.root, ".update.lock"), syscall.O_CREAT|syscall.O_RDWR|syscall.O_NONBLOCK|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), ".update.lock")
	info, err := f.Stat()
	if err != nil || !l.owned(info) || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		f.Close()
		return nil, errors.New("untrusted Agent update lock")
	}
	if err := syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, ErrBusy
		}
		return nil, err
	}
	return f, nil
}

func (l layout) cleanup() error {
	entries, err := os.ReadDir(l.root)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".update-stage-") || strings.HasPrefix(entry.Name(), ".update-tmp-") {
			if err := os.RemoveAll(filepath.Join(l.root, entry.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func (l layout) load() (journal, error) {
	var state journal
	file := filepath.Join(l.root, stateFile)
	info, err := os.Lstat(file)
	if errors.Is(err, os.ErrNotExist) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	if !l.owned(info) || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > 8192 {
		return state, errors.New("untrusted Agent update journal")
	}
	f, err := os.Open(file)
	if err != nil {
		return state, err
	}
	defer f.Close()
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&state); err != nil || !state.valid() {
		return journal{}, errors.New("invalid Agent update journal")
	}
	if _, err := dec.Token(); err != io.EOF {
		return journal{}, errors.New("invalid trailing data in Agent update journal")
	}
	return state, nil
}

func (l layout) save(state *journal) error {
	f, err := os.CreateTemp(l.root, ".update-tmp-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(state)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(f.Name(), filepath.Join(l.root, stateFile)); err != nil {
		return err
	}
	return syncDirectory(l.root)
}

func syncDirectory(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := f.Sync(); err != nil {
		return fmt.Errorf("could not persist Agent update directory: %w", err)
	}
	return nil
}

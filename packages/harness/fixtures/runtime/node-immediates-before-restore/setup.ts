// A global a setup file sets: the worker's own global is put back when the file ends, and this one
// goes with it.
globalThis.__SETUP_FLAG__ = 'set by the setup file'

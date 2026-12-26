// Full page load, kept in one place so it can be replaced in tests.
export const navigation = { go: (path, location = window.location) => location.assign(path) };

const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);
const separator = String.raw`[/\\]`;
const root = path.resolve(__dirname, '../..').split(/[\\/]/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(separator);
const generated = [String.raw`\.work`, String.raw`\.references`, 'data', `apps${separator}desktop${separator}src-tauri`, `apps${separator}mobile${separator}dist(?:-native)?`];
const previous = config.resolver.blockList;
config.resolver.blockList = [
  ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
  new RegExp(`^${root}${separator}(?:${generated.join('|')})(?:${separator}|$)`),
  /[/\\]node_modules[/\\].*_tmp_\d+(?:[/\\]|$)/,
];
module.exports = config;

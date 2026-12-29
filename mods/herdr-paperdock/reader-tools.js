import { settings } from 'herdr';
import { machine } from './machine.js';

const tools = { ...machine, ...settings()?.paperdock };
const git = tools.git || 'C:/Program Files/Git';
export const gitTools = `${git}/usr/bin`;
export const shell = `${git}/bin/sh.exe`;
export const python = tools.python || 'python.exe';
export const ripgrep = tools.rg || 'rg.exe';
export const popplerTool = name => tools.poppler ? `${tools.poppler}/${name}.exe` : `${name}.exe`;

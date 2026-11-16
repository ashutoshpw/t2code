// A backtick fence's info string cannot contain a backtick, so "```a``` is inline" is a code span.
export const FENCE_OPEN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
export const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|\r?$)/;
export const THEMATIC_BREAK = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})\r?$/;
export const DISPLAY_MATH_OPEN = /^ {0,3}\$\$/;
export const BLANK_LINE = /^[ \t]*\r?$/;

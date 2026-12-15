import { css } from 'lit';
import buttons2css from '../../../app-stdlib/css/buttons2.css.js';
import spinnercss from '../../../app-stdlib/css/com/spinner.css.js';

// The editor is dark in both color schemes (Monaco's custom-dark), so the panel is too.
const cssStr = css`
  ${buttons2css}
  ${spinnercss}

  :host {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font-size: 12px;
    color: #ddd;
    border-right: 1px solid #2a2a2a;
  }

  .empty {
    font-style: italic;
    color: #eee7;
    padding: 10px 16px;
  }

  .header {
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
    height: 26px;
    padding: 0 4px 0 10px;
    background: #3a3a3a;
    border-bottom: 1px solid #2a2a2a;
    color: #bbb;
  }

  .header .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .header .spinner {
    width: 9px;
    height: 9px;
    margin-right: 4px;
  }

  .icon-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: #bbb;
    cursor: pointer;
    font-size: 12px;
  }

  .icon-btn:hover {
    background: #4a4a4a;
    color: #fff;
  }

  .icon-btn:focus-visible {
    outline: 1px solid #0e639c;
  }

  .icon-btn .badge {
    position: absolute;
    right: 2px;
    bottom: 3px;
    font-size: 7px;
  }

  .tree {
    flex: 1;
    overflow: auto;
    padding: 2px 0 12px;
    outline: none;
  }

  .row {
    display: flex;
    align-items: center;
    height: 22px;
    padding-right: 8px;
    cursor: pointer;
    white-space: nowrap;
    border: 1px solid transparent;
  }

  .row:hover {
    background: #445;
  }

  .row.selected {
    background: var(--blue, #2864dc);
    color: #fff;
  }

  .tree:focus .row.focused {
    border-color: #0e639c;
  }

  /* rows picked with Shift or Cmd/Ctrl (the open file stays blue) */
  .row.picked:not(.selected) {
    background: #37373d;
  }

  .tree:focus .row.picked:not(.selected) {
    background: #04395e;
    color: #fff;
  }

  .tree {
    user-select: none;
  }

  .row.placeholder {
    color: #888;
    font-style: italic;
    cursor: default;
  }

  .row.placeholder:hover,
  .row.editing:hover {
    background: none;
  }

  .twisty {
    flex: none;
    width: 14px;
    display: inline-flex;
    justify-content: center;
    color: #999;
    font-size: 9px;
  }

  .twisty .fa-chevron-right {
    transition: transform 0.1s;
  }

  .twisty .fa-chevron-right.open {
    transform: rotate(90deg);
  }

  .twisty .spinner.small {
    width: 8px;
    height: 8px;
  }

  .icon {
    flex: none;
    padding: 0 5px 0 2px;
    color: #aaa;
  }

  .row.dir .icon {
    color: #c9a85a;
  }

  .row.selected .icon,
  .row.selected .twisty {
    color: #fff;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .name-input {
    flex: 1;
    min-width: 0;
    height: 18px;
    padding: 0 4px;
    font: inherit;
    color: #eee;
    background: #2b2b2b;
    border: 1px solid #0e639c;
    border-radius: 2px;
    outline: none;
  }

  .name-input.invalid {
    border-color: #be1100;
  }

  /* a drag over the panel: the folder it would drop into, and everything showing in it */
  .tree.drop-root,
  .row.in-drop:not(.selected) {
    background: #2b3d55;
  }

  .tree.drop-root {
    box-shadow: inset 0 0 0 1px #3b82c4;
  }

  .row.drop-target {
    box-shadow: inset 0 1px 0 #3b82c4;
  }

  .row.in-drop:not(.selected):hover {
    background: #2b3d55;
  }

  .row.dragging {
    opacity: 0.5;
  }

  .name-error {
    margin: 0 8px 2px 34px;
    padding: 3px 6px;
    font-size: 11px;
    color: #fff;
    background: #5a1d1d;
    border: 1px solid #be1100;
    border-radius: 2px;
    white-space: normal;
  }
`;
export default cssStr;

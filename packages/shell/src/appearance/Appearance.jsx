import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { Drawer, DrawerContent, DrawerTitle, DrawerDescription } from '@appica/ui-react/drawer';
import { groups, normalize, persist, readAppearance } from './registry.js';
import './themes/base.css';
import './themes/mountain.css';
import './density.css';
import './layout.css';
import './components.css';
import { ChartColors } from '@personal-workbench/core';

const Context = createContext(null);
export const useAppearance = () => useContext(Context);

export function AppearanceProvider({ children }) {
  const [saved, setSaved] = useState(readAppearance);
  const [preview, setPreview] = useState(null);
  const [temporary, setTemporary] = useState(false);
  const active = preview ?? saved;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const { theme, mode, layout, density } = active;
    Object.assign(root.dataset, { theme, layout, density });
    root.classList.toggle('dark', mode === 'dark');
    root.classList.toggle('light', mode === 'light');
    root.style.colorScheme = mode;
  }, [active]);

  const colors = usePalette(active.theme, active.mode);

  function save(value) {
    setTemporary(!persist(value));
    setSaved(value);
    setPreview(null);
  }
  function setThemeMode(next) {
    save({ ...saved, mode: typeof next === 'function' ? next(saved.mode) : next });
  }
  return <Context.Provider value={{ theme: active.theme, themeMode: active.mode, setThemeMode, openAppearance: () => setPreview(saved) }}>
    <ChartColors value={colors}>{children}</ChartColors>
    {preview && <Panel value={preview} change={setPreview} save={save} />}
    {temporary && <button className="appearance-warning" onClick={() => setTemporary(false)}>浏览器无法保存外观，本次会话仍可使用。关闭</button>}
  </Context.Provider>;
}

function Panel({ value, change, save }) {
  return <Drawer side="right" open onOpenChange={open => { if (!open) change(null); }}>
    <DrawerContent className="appearance" frame={false} backdropProps={{ className: "appearance-backdrop" }} closeButton={false}>
      <div className="choice-row"><DrawerTitle>外观与布局</DrawerTitle><button onClick={() => change(null)}>取消</button></div>
      <DrawerDescription>即时预览，保存后在当前浏览器生效。</DrawerDescription>
      {groups.map(([key, label, options]) => <fieldset key={key}>
        <legend>{label}</legend>
        <div className="choice-row">{options.map(option => <button key={option.id} aria-pressed={value[key] === option.id}
          onClick={() => change({ ...value, [key]: option.id })}>
          {key === 'theme' && <span data-swatch={option.id} />}
          {value.mode === 'dark' && option.night ? option.night : option.label}
        </button>)}</div>
      </fieldset>)}
      <div className="choice-row"><button onClick={() => change(normalize())}>恢复默认</button>
        <button className="save" onClick={() => save(value)}>保存外观</button></div>
    </DrawerContent>
  </Drawer>;
}

// Canvas cannot resolve CSS custom properties. Read the applied palette after layout.
function usePalette(theme, themeMode) {
  const [colors, setColors] = useState({});
  useEffect(() => {
    const style = getComputedStyle(document.documentElement);
    const keys = ['profit', 'loss', 'quiet', 'line', 'brand', 'negativeTrack', 'positiveTrack', 'chartSecondary', 'chartThird', 'chartFourth'];
    setColors(Object.fromEntries(keys.map(key => [key, style.getPropertyValue('--' + key).trim()])));
  }, [theme, themeMode]);
  return colors;
}

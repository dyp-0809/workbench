import { Palette, Archive } from '@appica/icons-react';
import { Button } from '@appica/ui-react/button';
import { Switch } from '@appica/ui-react/switch';
import { useAppearance } from './Appearance.jsx';

export function Toolbar({ onMenu, pageTitle, onSearch, onBackup }) {
  const { themeMode, setThemeMode, openAppearance } = useAppearance();
  return (
    <div className="page-theme-toggle flex items-center gap-3">
      <button className="open-nav" onClick={onMenu}>菜单</button>
      <span className="breadcrumb">工作台　/　{pageTitle}</span>
      <Button size="sm" variant="outline" aria-label="外观与布局" onClick={openAppearance}><Palette /><span>外观与布局</span></Button>
      <Button size="sm" variant="outline" aria-label="全局搜索" aria-keyshortcuts="Meta+K Control+K" onClick={onSearch}>
        搜索 <kbd className="text-xs text-foreground-muted">⌘ K</kbd>
      </Button>
      <label className="flex items-center gap-2 text-sm" title="切换明暗主题">
        <Switch aria-label="切换明暗主题" checked={themeMode === 'dark'} onCheckedChange={(checked) => setThemeMode(checked ? 'dark' : 'light')} />
        <span>{themeMode === 'dark' ? '暗' : '明'}</span>
      </label>
      <Button variant="outline" size="icon-sm" aria-label="备份" title="备份" onClick={onBackup}>
        <Archive aria-hidden="true" />
      </Button>
    </div>
  );
}

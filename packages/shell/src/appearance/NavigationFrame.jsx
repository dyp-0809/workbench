import { Drawer, DrawerContent, DrawerTitle } from '@appica/ui-react/drawer';
import { useEffect, useSyncExternalStore } from 'react';

const mobile = window.matchMedia('(max-width: 1050px)');
function subscribe(callback) {
  mobile.addEventListener('change', callback);
  return () => mobile.removeEventListener('change', callback);
}

export function NavigationFrame({ children, open, setOpen }) {
  const narrow = useSyncExternalStore(subscribe, () => mobile.matches);
  useEffect(() => {
    if (!narrow) setOpen(false);
  }, [narrow, setOpen]);
  if (!narrow) return children;
  return <Drawer side="left" open={open} onOpenChange={setOpen}>
    <DrawerContent className="nav-drawer" frame={false} closeLabel="关闭导航">
      <DrawerTitle className="sr-only">导航菜单</DrawerTitle>
      {children}
    </DrawerContent>
  </Drawer>;
}

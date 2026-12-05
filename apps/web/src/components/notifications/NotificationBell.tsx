/**
 * NotificationBell.tsx
 * 通知铃铛组件
 *
 * 功能:
 * - 显示未读通知数量
 * - 点击打开通知列表弹窗
 * - 使用SSE实时推送通知
 */

import { useState, useEffect, useRef } from 'react';
import { Bell, BellOff, WifiOff } from 'lucide-react';
import { NotificationList } from './NotificationList';
import { useNotificationStream } from './useNotificationStream';
import { cn } from '../../utils';

interface NotificationBellProps {
  className?: string;
  align?: 'left' | 'right' | 'center';
  direction?: 'up' | 'down';
}

export function NotificationBell({ className, align = 'right', direction = 'down' }: NotificationBellProps) {
  const { unreadCount, isConnected, refreshUnreadCount } = useNotificationStream();
  const [isOpen, setIsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const handleToggle = () => {
    setIsOpen(!isOpen);
    if (!isOpen) {
      void refreshUnreadCount();
    }
  };

  const handleNotificationClick = () => {
    setIsOpen(false);
    void refreshUnreadCount();
  };

  const alignClass = {
    left: 'left-0',
    right: 'right-0',
    center: 'left-1/2 -translate-x-1/2',
  }[align];

  const directionClass = direction === 'up' ? 'bottom-full mb-2' : 'top-full mt-2';

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        onClick={handleToggle}
        className={cn(
          'relative p-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors',
          className
        )}
        title={isConnected ? '通知 (实时连接)' : '通知 (离线)'}
      >
        {unreadCount > 0 ? (
          <>
            <Bell className={cn('h-5 w-5', isConnected ? 'text-gray-600 dark:text-gray-300' : 'text-gray-400')} />
            <span className="absolute -top-0.5 -right-0.5 flex items-center justify-center min-w-[18px] h-[18px] px-1 text-xs font-bold text-white bg-red-500 rounded-full">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
            {!isConnected && <WifiOff className="absolute -bottom-0.5 -left-0.5 h-3 w-3 text-amber-500" />}
          </>
        ) : (
          <>
            <BellOff className={cn('h-5 w-5', isConnected ? 'text-gray-400' : 'text-gray-300')} />
            {!isConnected && <WifiOff className="absolute -bottom-0.5 -left-0.5 h-3 w-3 text-amber-500" />}
          </>
        )}
      </button>

      {isOpen && (
        <div
          ref={popoverRef}
          className={cn(
            'absolute w-80 max-w-[calc(100vw-1.5rem)] sm:w-96 z-popover animate-in fade-in-0 zoom-in-95',
            alignClass,
            directionClass
          )}
        >
          <NotificationList
            onClose={() => setIsOpen(false)}
            onNotificationClick={handleNotificationClick}
            className="shadow-xl border border-gray-200 dark:border-gray-700"
          />
        </div>
      )}
    </div>
  );
}

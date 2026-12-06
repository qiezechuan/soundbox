// src/components/auth/AuthParts.tsx
// 登录页 / 初始化向导共用的小零件：外壳、品牌、字段、错误条。
//
// 外壳只负责「一块极光底 + 一张玻璃卡片 + 一行页脚」，配色全部来自 authTheme 写下的 --sb-* 变量，
// 所以深浅主题切换时这里不用改一行代码。形状与播放器一致：24px 圆角、1px 细边、内高光。

import React, { useId, useState } from 'react';
import { Eye, EyeOff, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthSurfaceTheme } from './authTheme';
import './auth.css';

/** 一张覆盖整个窗口的登录界面：极光底 + 噪点 + 居中的玻璃卡片 + 页脚。 */
export const AuthScaffold: React.FC<{ children: React.ReactNode; footer?: React.ReactNode }> = ({ children, footer }) => {
    const { style } = useAuthSurfaceTheme();

    return (
        <div className="sbauth-root" style={style}>
            <div className="sbauth-aurora" aria-hidden="true">
                <span />
                <span />
                <span />
            </div>
            <div className="sbauth-grain" aria-hidden="true" />
            <main className="sbauth-panel">{children}</main>
            <footer className="sbauth-page-foot">{footer ?? 'SOUNDBOX · FOLIA'}</footer>
        </div>
    );
};

/** 卡片顶部的品牌：一枚会呼吸的圆角方块 + 字标 + 一句话说明。 */
export const AuthBrand: React.FC<{ note?: React.ReactNode }> = ({ note }) => {
    const { t } = useTranslation();

    return (
        <div className="sbauth-brand">
            <div className="sbauth-mark" aria-hidden="true">
                <ShieldCheck size={24} strokeWidth={1.6} />
            </div>
            <div>
                <h1 className="sbauth-wordmark">{t('auth.wordmark')}</h1>
                <p className="sbauth-tagline">{note ?? t('auth.tagline')}</p>
            </div>
        </div>
    );
};

/** 错误条（会抖一下）与安静提示条（不抖）。 */
export const AuthAlert: React.FC<{ children: React.ReactNode; calm?: boolean }> = ({ children, calm }) => (
    <p className={calm ? 'sbauth-alert sbauth-alert--calm' : 'sbauth-alert'} role={calm ? undefined : 'alert'}>
        <TriangleAlert size={15} strokeWidth={1.8} aria-hidden="true" style={{ marginTop: 1, flexShrink: 0 }} />
        <span>{children}</span>
    </p>
);

interface AuthFieldProps {
    label: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    type?: 'text' | 'password';
    autoComplete?: string;
    autoFocus?: boolean;
    disabled?: boolean;
    invalid?: boolean;
    /** 输入框左侧的图标（CSS 用 `.sbauth-input-wrap > svg` 定位它）。 */
    icon?: React.ReactNode;
    /** 输入框右侧的按钮（密码可见性切换等）。 */
    trailing?: React.ReactNode;
    inputClassName?: string;
}

/** 一行带标签的输入框；标签与输入框用 useId 配好，读屏和点击标签都能落到框上。 */
export const AuthField: React.FC<AuthFieldProps> = ({
    label,
    value,
    onChange,
    placeholder,
    type = 'text',
    autoComplete,
    autoFocus,
    disabled,
    invalid,
    icon,
    trailing,
    inputClassName,
}) => {
    const id = useId();

    return (
        <div className="sbauth-field">
            <label className="sbauth-label" htmlFor={id}>{label}</label>
            <div className="sbauth-input-wrap">
                {icon}
                <input
                    id={id}
                    className={`sbauth-input${trailing ? ' sbauth-input--password' : ''}${inputClassName ? ` ${inputClassName}` : ''}`}
                    type={type}
                    value={value}
                    placeholder={placeholder}
                    autoComplete={autoComplete}
                    autoFocus={autoFocus}
                    disabled={disabled}
                    spellCheck={false}
                    aria-invalid={invalid ? 'true' : undefined}
                    onChange={event => onChange(event.target.value)}
                />
                {trailing}
            </div>
        </div>
    );
};

/** 密码框：可见性切换按钮自己管开合，标签按状态换（读屏会念出来）。 */
export const AuthPasswordField: React.FC<Omit<AuthFieldProps, 'type' | 'trailing'>> = (props) => {
    const { t } = useTranslation();
    const [revealed, setRevealed] = useState(false);

    return (
        <AuthField
            {...props}
            type={revealed ? 'text' : 'password'}
            trailing={(
                <button
                    type="button"
                    className="sbauth-eye"
                    aria-pressed={revealed}
                    aria-label={revealed ? t('auth.hidePassword') : t('auth.showPassword')}
                    title={revealed ? t('auth.hidePassword') : t('auth.showPassword')}
                    disabled={props.disabled}
                    onClick={() => setRevealed(current => !current)}
                >
                    {revealed ? <EyeOff size={16} strokeWidth={1.7} /> : <Eye size={16} strokeWidth={1.7} />}
                </button>
            )}
        />
    );
};

interface AuthSubmitProps {
    busy: boolean;
    idleLabel: string;
    busyLabel: string;
    onClick: () => void;
    disabled?: boolean;
    icon?: React.ReactNode;
}

/** 主按钮：忙的时候先把字淡掉一点、换个转圈，宽度不变，避免布局跳。 */
export const AuthSubmit: React.FC<AuthSubmitProps> = ({ busy, idleLabel, busyLabel, onClick, disabled, icon }) => (
    <button type="submit" className="sbauth-submit" onClick={onClick} disabled={busy || disabled}>
        {busy ? <span className="sbauth-spinner" aria-hidden="true" /> : icon}
        <span>{busy ? busyLabel : idleLabel}</span>
    </button>
);

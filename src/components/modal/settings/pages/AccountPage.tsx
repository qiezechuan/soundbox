// src/components/modal/settings/pages/AccountPage.tsx
// 设置 → 账号：自己是谁、怎么改密码、访客能不能听，管理员再加一张用户表。
//
// 这一页不自己存状态：所有账号数据都在 useAuthStore 里，页面只是把动作接到那几个方法上。
// 密码规则与后端一致（至少 8 位），本地先挡一道，省得用户等一次往返才知道少了两个字。

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../../../stores/useAuthStore';
import type { AuthRole } from '../../../../services/auth/authClient';
import { authErrorMessage } from '../../../auth/authMessages';
import { Button, Group, Row, Select, Status, TextField, Toggle, Value, option, type SettingsGroupDef, type SettingsOptionDef } from '../kit';

// src/components/modal/settings/pages/AccountPage.tsx 的选项声明：设置页搜索靠它找到这些行。
const ME: SettingsGroupDef = { id: 'account-me', titleKey: 'auth.account.meTitle' };
const PASSWORD: SettingsGroupDef = { id: 'account-password', titleKey: 'auth.account.passwordTitle' };
const ACCESS: SettingsGroupDef = { id: 'account-access', titleKey: 'auth.account.accessTitle' };
const PEOPLE: SettingsGroupDef = { id: 'account-people', titleKey: 'auth.account.usersTitle' };

const O = {
    username: option(ME, 'account-username', 'auth.account.fieldUsername'),
    role: option(ME, 'account-role', 'auth.account.fieldRole'),
    source: option(ME, 'account-source', 'auth.account.fieldSource'),
    lastLogin: option(ME, 'account-last-login', 'auth.account.fieldLastLogin'),
    logout: option(ME, 'account-logout', 'auth.account.logout'),
    currentPassword: option(PASSWORD, 'account-current-password', 'auth.account.currentPassword'),
    newPassword: option(PASSWORD, 'account-new-password', 'auth.account.newPassword'),
    guestPlayback: option(ACCESS, 'account-guest-playback', 'auth.allowGuestPlayback'),
    gateway: option(ACCESS, 'account-gateway', 'auth.account.gatewayTitle'),
    createUser: option(PEOPLE, 'account-create-user', 'auth.account.createUser'),
};

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const PASSWORD_MIN_LENGTH = 8;

/** 上次登录时间的本机写法；没有就说明没有（首次登录前）。 */
const formatMoment = (iso: string | null, locale: string, emptyLabel: string): string => {
    if (!iso) return emptyLabel;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return emptyLabel;
    return date.toLocaleString(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};

const RoleSelect: React.FC<{ value: AuthRole; disabled?: boolean; onChange: (role: AuthRole) => void }> = ({ value, disabled, onChange }) => {
    const { t } = useTranslation();
    return (
        <Select
            value={value}
            disabled={disabled}
            onChange={next => onChange(next as AuthRole)}
            options={[
                { value: 'admin' as AuthRole, label: t('auth.account.roleAdmin') },
                { value: 'user' as AuthRole, label: t('auth.account.roleUser') },
            ]}
        />
    );
};

const AccountPage: React.FC = () => {
    const { t, i18n } = useTranslation();
    const user = useAuthStore(state => state.user);
    const isGuest = useAuthStore(state => state.isGuest);
    const busy = useAuthStore(state => state.busy);
    const errorCode = useAuthStore(state => state.errorCode);
    const retryAfterMs = useAuthStore(state => state.retryAfterMs);
    const status = useAuthStore(state => state.status);
    const clearError = useAuthStore(state => state.clearError);
    const changePassword = useAuthStore(state => state.changePassword);
    const setGuestPlayback = useAuthStore(state => state.setGuestPlayback);
    const logout = useAuthStore(state => state.logout);
    const loadUsers = useAuthStore(state => state.loadUsers);
    const adminCreateUser = useAuthStore(state => state.adminCreateUser);
    const adminUpdateUser = useAuthStore(state => state.adminUpdateUser);
    const adminDeleteUser = useAuthStore(state => state.adminDeleteUser);

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [passwordNotice, setPasswordNotice] = useState<'idle' | 'saved' | 'short' | 'mismatch'>('idle');

    const [newUsername, setNewUsername] = useState('');
    const [newUserPassword, setNewUserPassword] = useState('');
    const [createdNotice, setCreatedNotice] = useState(false);
    const [pendingDelete, setPendingDelete] = useState<string | null>(null);
    const [people, setPeople] = useState<Array<{ id: string; username: string; displayName: string; role: AuthRole; status: 'active' | 'disabled'; source: string }>>([]);

    const isAdmin = user?.role === 'admin';
    const guestPlaybackAllowed = Boolean(status?.guestPlaybackAllowed);

    // 只有管理员需要这张表；每次进页面拉一次，动作之后也会重拉。
    useEffect(() => {
        if (!isAdmin) return;
        let alive = true;
        void loadUsers().then(users => {
            if (alive) {
                setPeople(users.map(entry => ({
                    id: entry.id,
                    username: entry.username,
                    displayName: entry.displayName,
                    role: entry.role,
                    status: entry.status,
                    source: entry.source,
                })));
            }
        });
        return () => { alive = false; };
    }, [isAdmin, loadUsers]);

    const refreshPeople = async () => {
        const users = await loadUsers();
        setPeople(users.map(entry => ({
            id: entry.id,
            username: entry.username,
            displayName: entry.displayName,
            role: entry.role,
            status: entry.status,
            source: entry.source,
        })));
    };

    const submitPassword = async () => {
        clearError();
        if (newPassword.length < PASSWORD_MIN_LENGTH) {
            setPasswordNotice('short');
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordNotice('mismatch');
            return;
        }
        const ok = await changePassword({ currentPassword, newPassword, confirmPassword });
        if (ok) {
            setPasswordNotice('saved');
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
        } else {
            setPasswordNotice('idle');
        }
    };

    const submitNewUser = async () => {
        clearError();
        setCreatedNotice(false);
        if (!newUsername.trim() || newUserPassword.length < PASSWORD_MIN_LENGTH) {
            setPasswordNotice(newUserPassword.length < PASSWORD_MIN_LENGTH ? 'short' : 'idle');
            return;
        }
        const ok = await adminCreateUser({ username: newUsername, password: newUserPassword, role: 'user' });
        if (ok) {
            setNewUsername('');
            setNewUserPassword('');
            setCreatedNotice(true);
            await refreshPeople();
        }
    };

    const errorText = passwordNotice === 'short'
        ? t('auth.passwordRule', { count: PASSWORD_MIN_LENGTH })
        : passwordNotice === 'mismatch'
            ? t('auth.errors.password-mismatch')
            : authErrorMessage(t, errorCode);

    if (!user) {
        // 访客（或会话刚好过期）进来时，这一页只说明现状并给一条去登录的路。
        return (
            <Group def={ME}>
                <Row option={O.username} hint={t('auth.account.guestHint')}>
                    <Value>{isGuest ? t('auth.account.guestBadge') : t('auth.account.notSignedIn')}</Value>
                </Row>
                <Row option={O.logout}>
                    <Button onClick={() => { void logout(); }}>{t('auth.account.signInNow')}</Button>
                </Row>
            </Group>
        );
    }

    return (
        <>
            <Group def={ME}>
                <Row option={O.username}>
                    <Value>{user.username}</Value>
                </Row>
                <Row option={O.role}>
                    <Status tone={user.role === 'admin' ? 'ok' : undefined}>
                        {user.role === 'admin' ? t('auth.account.roleAdmin') : t('auth.account.roleUser')}
                    </Status>
                </Row>
                <Row option={O.source}>
                    <Value>{user.source === 'nas' ? t('auth.account.sourceNas') : t('auth.account.sourceLocal')}</Value>
                </Row>
                <Row option={O.lastLogin}>
                    <Value>{formatMoment(user.lastLoginAt, i18n.language, t('auth.account.never'))}</Value>
                </Row>
                <Row option={O.logout} hint={t('auth.account.logoutHint')}>
                    <Button onClick={() => { void logout(); }} disabled={busy}>{t('auth.account.logout')}</Button>
                </Row>
            </Group>

            <Group def={PASSWORD} foot={retryAfterMs ? t('auth.errors.too-many-attempts') : undefined}>
                <Row option={O.currentPassword}>
                    <TextField
                        type="password"
                        value={currentPassword}
                        onChange={setCurrentPassword}
                        disabled={busy || !user.hasPassword}
                        placeholder={t('auth.account.currentPasswordPlaceholder')}
                    />
                </Row>
                <Row option={O.newPassword}>
                    <TextField
                        type="password"
                        value={newPassword}
                        onChange={value => { setNewPassword(value); setPasswordNotice('idle'); }}
                        disabled={busy}
                        placeholder={t('auth.account.newPasswordPlaceholder')}
                    />
                </Row>
                <Row
                    label={t('auth.account.confirmNewPassword')}
                    hint={t('auth.passwordRule', { count: PASSWORD_MIN_LENGTH })}
                    below={(
                        <div className="flex items-center justify-between gap-3 pt-1">
                            <span className="text-xs leading-[18px] text-[color:var(--st-t3)]">
                                {passwordNotice === 'saved' ? t('auth.account.passwordSaved') : (errorCode ? errorText : null)}
                            </span>
                            <Button variant="primary" onClick={() => { void submitPassword(); }} disabled={busy}>
                                {busy ? t('auth.account.saving') : t('auth.account.savePassword')}
                            </Button>
                        </div>
                    )}
                >
                    <TextField
                        type="password"
                        value={confirmPassword}
                        onChange={value => { setConfirmPassword(value); setPasswordNotice('idle'); }}
                        disabled={busy}
                        placeholder={t('auth.account.confirmNewPasswordPlaceholder')}
                    />
                </Row>
            </Group>

            <Group def={ACCESS}>
                <Row
                    option={O.gateway}
                    hint={status?.gatewayAvailable ? t('auth.account.gatewayOn') : t('auth.account.gatewayOff')}
                >
                    <Status tone={status?.gatewayAvailable ? 'ok' : undefined}>
                        {status?.gatewayAvailable ? t('auth.account.gatewayAvailable') : t('auth.account.gatewayMissing')}
                    </Status>
                </Row>
                <Row
                    option={O.guestPlayback}
                    hint={t('auth.allowGuestPlaybackHint')}
                    disabled={!isAdmin}
                    note={isAdmin ? undefined : t('auth.account.adminOnly')}
                >
                    <Toggle
                        checked={guestPlaybackAllowed}
                        disabled={!isAdmin || busy}
                        onChange={allow => { void setGuestPlayback(allow); }}
                    />
                </Row>
            </Group>

            {isAdmin && (
                <Group
                    def={PEOPLE}
                    action={(
                        <span className="text-xs text-[color:var(--st-t3)]">
                            {t('auth.account.usersCount', { count: people.length })}
                        </span>
                    )}
                >
                    {people.map(person => {
                        const isSelf = person.id === user.id;
                        return (
                            <Row
                                key={person.id}
                                label={(
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="truncate">{person.displayName || person.username}</span>
                                        <span className="truncate text-xs text-[color:var(--st-t3)]">@{person.username}</span>
                                        {person.source === 'nas' && <span className="shrink-0 rounded bg-[var(--st-fill)] px-1 text-[11px] text-[color:var(--st-t3)]">NAS</span>}
                                        {isSelf && <span className="shrink-0 rounded bg-[var(--st-fill)] px-1 text-[11px] text-[color:var(--st-t3)]">{t('auth.account.you')}</span>}
                                    </span>
                                )}
                                disabled={isSelf}
                                hint={person.status === 'disabled' ? t('auth.account.disabledHint') : undefined}
                            >
                                <RoleSelect
                                    value={person.role}
                                    disabled={busy || isSelf}
                                    onChange={next => {
                                        void adminUpdateUser(person.id, { role: next }).then(ok => { if (ok) void refreshPeople(); });
                                    }}
                                />
                                <Toggle
                                    checked={person.status === 'active'}
                                    disabled={busy || isSelf}
                                    onChange={enabled => {
                                        void adminUpdateUser(person.id, { status: enabled ? 'active' : 'disabled' }).then(ok => { if (ok) void refreshPeople(); });
                                    }}
                                />
                                {pendingDelete === person.id ? (
                                    <>
                                        <Button onClick={() => setPendingDelete(null)}>{t('ui.cancel')}</Button>
                                        <Button
                                            variant="primary"
                                            disabled={busy}
                                            onClick={() => {
                                                void adminDeleteUser(person.id).then(ok => {
                                                    setPendingDelete(null);
                                                    if (ok) void refreshPeople();
                                                });
                                            }}
                                        >
                                            {t('auth.account.deleteConfirm')}
                                        </Button>
                                    </>
                                ) : (
                                    <Button onClick={() => setPendingDelete(person.id)} disabled={busy || isSelf}>
                                        {t('auth.account.delete')}
                                    </Button>
                                )}
                            </Row>
                        );
                    })}

                    <Row
                        option={O.createUser}
                        hint={t('auth.account.createHint')}
                        below={(
                            <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
                                <TextField value={newUsername} onChange={setNewUsername} disabled={busy} placeholder={t('auth.account.createUsername')} />
                                <TextField type="password" value={newUserPassword} onChange={setNewUserPassword} disabled={busy} placeholder={t('auth.account.createPassword')} />
                                <Button variant="primary" onClick={() => { void submitNewUser(); }} disabled={busy}>
                                    {t('auth.account.create')}
                                </Button>
                                {createdNotice && <span className="text-xs text-[color:var(--st-t3)]">{t('auth.account.created')}</span>}
                            </div>
                        )}
                    >
                        <span />
                    </Row>
                </Group>
            )}
        </>
    );
};

export default AccountPage;

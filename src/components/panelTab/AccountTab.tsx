import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AudioQualityPreference } from '../../types/onlineMusic';
import { Select } from '../modal/settings/kit';
import { GroupLine } from './shell/GroupLine';
import { PanelRow } from './shell/PanelRow';
import { PlaybackSignalPathButton } from '../hifi/PlaybackSignalPathButton';

// src/components/panelTab/AccountTab.tsx
// soundbox：纯本地曲库播放器，没有在线平台的账号可显示，也没有平台账号要登出或同步。
// 面板这一页只剩播放设置：音质偏好与信号链路的说明。

interface AccountTabProps {
    audioQuality: AudioQualityPreference;
    onAudioQualityChange: (quality: AudioQualityPreference) => void;
}

const AUDIO_QUALITY_OPTIONS: Array<{
    value: AudioQualityPreference;
    labelKey: string;
}> = [
    { value: 'standard', labelKey: 'account.qualityStandard' },
    { value: 'high', labelKey: 'account.qualityExhigh' },
    { value: 'ultra', labelKey: 'account.qualityUltra' },
    { value: 'lossless', labelKey: 'account.qualityLossless' },
    { value: 'hires', labelKey: 'account.qualityHires' },
];

const AccountTab: React.FC<AccountTabProps> = ({
    audioQuality,
    onAudioQualityChange,
}) => {
    const { t } = useTranslation();

    return (
        <div>
            {/* 本机曲库的音质偏好：一个值，播放本地文件时按它取源。 */}
            <PanelRow label={t('account.audioQuality')}>
                <Select
                    name={t('account.audioQuality')}
                    // The panel sits at the bottom of the window: a list that opens down covers the tab row.
                    preferAbove
                    value={audioQuality}
                    options={AUDIO_QUALITY_OPTIONS.map(option => ({ value: option.value, label: t(option.labelKey) }))}
                    onChange={(quality) => { if (quality !== audioQuality) onAudioQualityChange(quality); }}
                />
            </PanelRow>

            <GroupLine />

            <PlaybackSignalPathButton />
        </div>
    );
};

export default AccountTab;

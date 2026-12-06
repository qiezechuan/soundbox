import React from 'react';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import sponsorQr from '../../../../../img/sponsor-qr.jpg';
import { BILIBILI_HOME_URL } from '../../../shared/officialChannels';
import { openOutsideLink } from '../../../../utils/system/outsideLink';
import { Button, Group, Row, option, type SettingsGroupDef, type SettingsOptionDef } from '../kit';

// src/components/modal/settings/pages/SupportPage.tsx
// The 赞赏支持 page: the project's own reward code (img/sponsor-qr.jpg, the same picture the README
// carries), what it is and is not, and a line to the repository for the people who would rather
// give a star than money. Nothing here talks to a server: the code is a picture, the star is a link.

const DONATE: SettingsGroupDef = { id: 'supportDonate', titleKey: 'support.groupTitle' };
const STAR: SettingsGroupDef = { id: 'supportStar', titleKey: 'support.starGroupTitle' };

const O = {
    qr: option(DONATE, 'supportQrCode', 'support.headline'),
    star: option(STAR, 'supportStarRepo', 'support.starLabel'),
    bilibili: option(STAR, 'supportBilibili', 'support.bilibiliLabel'),
};

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const REPOSITORY_URL = 'https://github.com/qiezechuan/soundbox';
const REPOSITORY_NAME = 'qiezechuan/soundbox';
const BILIBILI_NAME = 'space.bilibili.com/85502871';

const SupportPage: React.FC = () => {
    const { t } = useTranslation();

    return (
        <>
            <Group def={DONATE} bare foot={t('support.thanks')}>
                <Row option={O.qr} hint={t('support.scanHint')} note={t('support.note')}>
                    {/* 白底保留：赞赏码是深色图案，卡片在深色主题里也照样扫得出来。 */}
                    <img
                        src={sponsorQr}
                        alt={t('support.qrAlt')}
                        className="h-28 w-28 rounded-lg bg-white object-contain p-1 shadow-[0_0_0_1px_var(--st-line)] sm:h-32 sm:w-32"
                    />
                </Row>
            </Group>

            <Group def={STAR}>
                <Row option={O.star} hint={t('support.starHint')}>
                    <Button onClick={() => openOutsideLink(REPOSITORY_URL)}>
                        {REPOSITORY_NAME}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
                <Row option={O.bilibili} hint={t('support.bilibiliHint')}>
                    <Button onClick={() => openOutsideLink(BILIBILI_HOME_URL)}>
                        {BILIBILI_NAME}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
            </Group>
        </>
    );
};

export default SupportPage;

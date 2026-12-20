const KONNECT_ONBOARDING_KEY = 'konnect.hasSeenKonnectOAuthNotice';

export const hasSeenKonnectOAuthNotice = () => window.localStorage.getItem(KONNECT_ONBOARDING_KEY) === 'true';

export const markKonnectOAuthNoticeSeen = () => window.localStorage.setItem(KONNECT_ONBOARDING_KEY, 'true');

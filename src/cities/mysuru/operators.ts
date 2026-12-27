import type { TransitOperator } from '../types.ts'

export const MYSURU_OPERATORS: readonly TransitOperator[] = [
  {
    id: 'ksrtc-mysuru',
    cityId: 'mysuru',
    name: 'Karnataka State Road Transport Corporation (Mysuru City)',
    shortName: 'KSRTC',
    type: 'government',
    modes: ['bus'],
    website: 'https://ksrtc.karnataka.gov.in/',
    timezone: 'Asia/Kolkata',
    brandColor: '#b91c1c',
    textColor: '#ffffff',
    isVerifiedAgency: true,
    dataVerified: false,
    notes: 'Future city configuration placeholder. No dataset or live feed is currently verified.',
    serviceClasses: [
      {
        id: 'ksrtc',
        label: 'City Bus',
        markerIcon: 'bus-ksrtc',
        color: '#b91c1c',
      },
    ],
  },
]

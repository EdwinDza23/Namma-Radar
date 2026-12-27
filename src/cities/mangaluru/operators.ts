import type { TransitOperator } from '../types.ts'

export const MANGALURU_OPERATORS: readonly TransitOperator[] = [
  {
    id: 'dk-private',
    cityId: 'mangaluru',
    name: 'Mangaluru Private City Bus Operators',
    shortName: 'Private Bus',
    type: 'private',
    modes: ['bus'],
    timezone: 'Asia/Kolkata',
    brandColor: '#0f766e',
    textColor: '#ffffff',
    isVerifiedAgency: false,
    dataVerified: false,
    notes:
      'Grouped private city bus operators in Mangaluru. Backed by community MIT route lists paired with ODbL 1.0 OpenStreetMap stops; operator-level permit verification pending.',
    serviceClasses: [
      {
        id: 'city-private',
        label: 'City Bus',
        markerIcon: 'bus-blue',
        color: '#0f766e',
      },
      {
        id: 'express',
        label: 'Express',
        markerIcon: 'bus-vajra',
        color: '#1d4ed8',
        keywords: ['express', 'exp'],
      },
    ],
  },
  {
    id: 'ksrtc-mangaluru',
    cityId: 'mangaluru',
    name: 'Karnataka State Road Transport Corporation (Mangaluru Division)',
    shortName: 'KSRTC',
    type: 'government',
    modes: ['bus'],
    website: 'https://ksrtc.karnataka.gov.in/',
    timezone: 'Asia/Kolkata',
    brandColor: '#b91c1c',
    textColor: '#ffffff',
    isVerifiedAgency: true,
    dataVerified: false,
    notes:
      'Disabled until urban Mangaluru KSRTC route and stop coverage is verified. No live GPS feed is publicly available.',
    serviceClasses: [
      {
        id: 'ksrtc',
        label: 'KSRTC',
        markerIcon: 'bus-ksrtc',
        color: '#b91c1c',
        keywords: ['ksrtc'],
      },
    ],
  },
]

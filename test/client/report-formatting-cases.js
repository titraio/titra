import { expect } from 'chai'
import { getUserTimeUnitAbbreviated, getUserTimeUnitVerbose, numberWithUserPrecision, timeInUserUnit } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import hex2rgba from '../../imports/utils/hex2rgba.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'

export function reportFormattingCases() {
  it('converts an ordinary project accent and rejects an invalid-length legacy color', function () {
    expect(hex2rgba('#009688')).to.equal('rgba(0,150,136,0.5)')
    expect(hex2rgba('#009688', 25)).to.equal('rgba(0,150,136,0.25)')
    expect(hex2rgba('#00')).to.equal(false)
  })

  it('formats hours, minutes and project days without displaying a rounded-away duration as work', async function () {
    try {
      await setTimePreferences('h', 2, 0)
      expect(timeInUserUnit(1.125)).to.equal('1.13')
      expect(timeInUserUnit(0)).to.equal(false)
      expect(numberWithUserPrecision(2.375)).to.equal('2.38')
      expect(getUserTimeUnitVerbose()).to.equal(t('globals.hour_plural'))
      expect(getUserTimeUnitAbbreviated()).to.equal(t('globals.unit_hour_short'))

      await setTimePreferences('m', 2, 0)
      expect(timeInUserUnit(0.625)).to.equal('37.50')
      expect(timeInUserUnit(0.00001)).to.equal(undefined)
      expect(getUserTimeUnitVerbose()).to.equal(t('globals.minute_plural'))
      expect(getUserTimeUnitAbbreviated()).to.equal(t('globals.unit_minute_short'))

      await setTimePreferences('d', 2, 0)
      expect(timeInUserUnit(3.75)).to.equal('0.50')
      expect(timeInUserUnit(0.001)).to.equal(undefined)
      expect(getUserTimeUnitVerbose()).to.equal(t('globals.day_plural'))
      expect(getUserTimeUnitAbbreviated()).to.equal(t('globals.unit_day_short'))
    } finally {
      await resetTimePreferences()
    }
  })
}

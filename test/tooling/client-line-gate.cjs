function validateMinimum(value) {
  const minimum = Number(value.trim())
  if (!value.trim() || !Number.isFinite(minimum) || minimum < 0 || minimum > 100) {
    throw new Error('TITRA_CLIENT_MIN_LINES must be between 0 and 100')
  }
  return minimum
}

function meetsMinimum({ covered, total }, minimum) {
  return Number.isSafeInteger(covered) && Number.isSafeInteger(total)
    && covered >= 0 && total > 0 && covered <= total
    && covered * 100 >= minimum * total
}

module.exports = { validateMinimum, meetsMinimum }

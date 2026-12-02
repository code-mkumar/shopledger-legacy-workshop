'use strict';

var crypto = require('crypto');

// Hash to a fixed-size value before timingSafeEqual so length mismatches do not
// require an early return or reveal credential length through the comparison.
exports.timingSafeEqual = function (provided, expected) {
  var providedDigest = crypto.createHash('sha256').update(String(provided == null ? '' : provided), 'utf8').digest();
  var expectedDigest = crypto.createHash('sha256').update(String(expected == null ? '' : expected), 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
};

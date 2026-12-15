import { describe, expect, jest, test } from '@jest/globals'
import { metadataLines } from './meta'
import './service'

test('decorator metadata names each declared type', () => {
  expect(metadataLines()).toEqual([
    'name design:type String',
    'count design:type Number',
    'flag design:type Boolean',
    'local design:type Local',
    'mode design:type Number',
    'alias design:type String',
    'when design:type Date',
    'list design:type Array',
    'either design:type Object',
    'class design:paramtypes [Local, Number, String]',
  ])
})

import * as XLSX from 'xlsx'

import { parseDocumentBuffer } from '@/lib/utils/parse-document'

describe('parseDocumentBuffer', () => {
  it('extracts visible text from html documents', async () => {
    const html = `
      <html>
        <head>
          <style>.hidden { display: none; }</style>
          <script>console.log('ignored')</script>
        </head>
        <body>
          <h1>Help Center</h1>
          <p>Password reset &amp; account recovery</p>
        </body>
      </html>
    `

    const result = await parseDocumentBuffer(Buffer.from(html), 'html')

    expect(result).toContain('Help Center')
    expect(result).toContain('Password reset & account recovery')
    expect(result).not.toContain('console.log')
    expect(result).not.toContain('<h1>')
  })

  it('renders workbook sheets and rows into readable text', async () => {
    const workbook = XLSX.utils.book_new()
    const worksheet = XLSX.utils.aoa_to_sheet([
      ['Question', 'Answer'],
      ['Reset password', 'Use the password reset link'],
    ])
    XLSX.utils.book_append_sheet(workbook, worksheet, 'FAQ')

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const result = await parseDocumentBuffer(buffer, 'xlsx')

    expect(result).toContain('Sheet: FAQ')
    expect(result).toContain('Question')
    expect(result).toContain('Reset password')
    expect(result).toContain('Use the password reset link')
  })

  it('preserves empty cells inside workbook rows so matrix columns do not shift', async () => {
    const workbook = XLSX.utils.book_new()
    const worksheet = XLSX.utils.aoa_to_sheet([
      ['Question', 'Roku', 'Google'],
      ['No picture', '', 'Use Google TV picture settings'],
    ])
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Matrix')

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const result = await parseDocumentBuffer(buffer, 'xlsx')

    expect(result).toContain('Question | Roku | Google')
    expect(result).toContain('No picture |  | Use Google TV picture settings')
  })

  it('escapes workbook cell newlines and pipes so rows stay parseable', async () => {
    const workbook = XLSX.utils.book_new()
    const worksheet = XLSX.utils.aoa_to_sheet([
      ['Question', 'Alternative Saying', 'default', '65M550KU'],
      ['How to use Alexa?', 'Set up Alexa\nConnect TV to Alexa', 'Default A|B answer', 'Model answer'],
    ])
    XLSX.utils.book_append_sheet(workbook, worksheet, 'FAQ')

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const result = await parseDocumentBuffer(buffer, 'xlsx')

    expect(result.split('\n')).toHaveLength(3)
    expect(result).toContain('Set up Alexa\\nConnect TV to Alexa')
    expect(result).toContain('Default A\\|B answer')
  })

  it('keeps plain text documents unchanged', async () => {
    const result = await parseDocumentBuffer(Buffer.from('plain text body'), 'txt')

    expect(result).toBe('plain text body')
  })

  it('keeps doc html fallback behavior intact', async () => {
    const result = await parseDocumentBuffer(Buffer.from('<p>Legacy doc body</p>'), 'doc')

    expect(result).toContain('Legacy doc body')
    expect(result).not.toContain('<p>')
  })
})

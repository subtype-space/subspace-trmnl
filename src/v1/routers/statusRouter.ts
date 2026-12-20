import { checkDatabase } from '../../utils/dbConnector.js'
import { config } from '../../config.js'
import express from 'express'
import statusController from '../controllers/statusController.js'

const statusRouter = express.Router()

statusRouter.get('/', statusController)

statusRouter.get('/ready', (_req, res) => {
  try {
    checkDatabase()
    const { apiKey, provider } = config.aerodatabox
    const flightsEnabled = config.trmnl.flightsClientId || config.trmnl.flightsClientSecret || apiKey
    const flightsReady =
      apiKey &&
      config.trmnl.flightsClientId &&
      config.trmnl.flightsClientSecret &&
      ['direct', 'apimarket', 'rapidapi'].includes(provider)
    const ready = /^https?:$/.test(new URL(config.api.publicBaseUrl).protocol) && (!flightsEnabled || !!flightsReady)
    res.status(ready ? 200 : 503).json({ ready })
  } catch {
    res.status(503).json({ ready: false })
  }
})

export default statusRouter
